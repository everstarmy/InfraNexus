package repository

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	"gorm.io/gorm"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

type passiveRepo struct{ db *gorm.DB }

func NewPassiveRepository(db *gorm.DB) domain.PassiveRepository { return &passiveRepo{db} }
func (r *passiveRepo) Center(ctx context.Context) (uuid.UUID, error) {
	var id uuid.UUID
	err := r.db.WithContext(ctx).Raw("SELECT id FROM mon_executor WHERE kind='center' AND registration_status='approved'").Row().Scan(&id)
	return id, err
}
func (r *passiveRepo) Revisions(ctx context.Context, protocol string, node uuid.UUID, version int64) ([]domain.PassiveRevision, error) {
	rows := []domain.PassiveRevision{}
	q := r.db.WithContext(ctx).Table("mon_passive_policy").Where("protocol=?", protocol)
	if node != uuid.Nil {
		q = q.Where("node=?", node)
	}
	if version > 0 {
		q = q.Where("version=?", version)
	} else if version == 0 {
		q = q.Select("DISTINCT ON (node) *").Order("node")
	}
	err := q.Order("version DESC").Limit(100).Find(&rows).Error
	return rows, err
}
func (r *passiveRepo) Credential(ctx context.Context, id uuid.UUID) (string, int64, error) {
	var row struct {
		EncryptedPayload string
		Version          int64
	}
	err := r.db.WithContext(ctx).Table("mon_credential").Select("encrypted_payload,version").Where("id=? AND revoked_at IS NULL AND kind IN ('snmp_community','snmp_usm')", id).Limit(1).Find(&row).Error
	return row.EncryptedPayload, row.Version, err
}
func (r *passiveRepo) Publish(ctx context.Context, v domain.PassiveRevision) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var id struct{ ID uuid.UUID }
		if err := tx.Raw("SELECT id FROM mon_executor WHERE id=? AND registration_status='approved' FOR UPDATE", v.Node).Scan(&id).Error; err != nil {
			return err
		}
		if id.ID == uuid.Nil {
			return apperr.ErrParamInvalid
		}
		var last int64
		if err := tx.Raw("SELECT coalesce(max(version),0) FROM mon_passive_policy WHERE node=? AND protocol=?", v.Node, v.Protocol).Scan(&last).Error; err != nil {
			return err
		}
		if last+1 != v.Version {
			return apperr.ErrResourceConflict
		}
		for _, b := range v.Policy.Data().Sources {
			var exists bool
			if err := tx.Raw("SELECT EXISTS(SELECT 1 FROM ast_device WHERE id=?)", b.Device).Scan(&exists).Error; err != nil {
				return err
			}
			if !exists {
				return apperr.ErrParamInvalid
			}
		}
		return tx.Table("mon_passive_policy").Create(&v).Error
	})
}
func (r *passiveRepo) Store(ctx context.Context, row domain.PassiveRecord, key string, generation, credential int64) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var active struct{ ID uuid.UUID }
		err := tx.Raw(`SELECT p.id FROM mon_executor e JOIN mon_passive_policy p ON p.node=e.id
 WHERE e.id=? AND e.registration_status='approved' AND p.protocol=?
 AND ((e.kind='center' AND ?=0) OR (e.kind='satellite' AND EXISTS(SELECT 1 FROM mon_enrollment a WHERE a.node_id=e.id AND a.state='approved' AND a.generation=?)))
 ORDER BY p.version DESC LIMIT 1 FOR SHARE OF e`, row.Node, row.Protocol, generation, generation).Scan(&active).Error
		if err != nil {
			return err
		}
		if active.ID != row.Revision {
			return apperr.ErrPermissionDenied
		}
		if row.Protocol == "snmp" {
			var id struct{ ID uuid.UUID }
			if err = tx.Raw(`SELECT c.id FROM mon_credential c JOIN mon_passive_policy p ON c.id=(p.policy->>'credential')::uuid
 WHERE p.id=? AND c.revoked_at IS NULL AND c.version=? FOR SHARE OF c`, active.ID, credential).Scan(&id).Error; err != nil {
				return err
			}
			if id.ID == uuid.Nil {
				return apperr.ErrPermissionDenied
			}
		}
		res := tx.Exec("INSERT INTO mon_passive_receipt(id,fingerprint,received) VALUES(?,?,?) ON CONFLICT DO NOTHING", row.ID, key, row.Received)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			res = tx.Exec("UPDATE mon_passive_receipt SET duplicates=duplicates+1 WHERE fingerprint=?", key)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected == 0 {
				return apperr.ErrResourceConflict
			}
			return nil
		}
		if row.Device == nil {
			res = tx.Exec(`INSERT INTO mon_passive_quota(node,window_start,count) VALUES(?,date_trunc('minute',now()),1)
 ON CONFLICT(node,window_start) DO UPDATE SET count=mon_passive_quota.count+1 WHERE mon_passive_quota.count<100`, row.Node)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected == 0 {
				return apperr.ErrResourceConflict
			}
		}
		if err = tx.Table("mon_passive_record").Create(&row).Error; err != nil {
			return err
		}
		for _, e := range row.Analysis.Data().Events {
			id := uuid.New()
			if err = tx.Exec("INSERT INTO mon_passive_event(id,received,record_id,device,node,event) VALUES(?,?,?,?,?,?)", id, row.Received, row.ID, row.Device, row.Node, datatypes.NewJSONType(e)).Error; err != nil {
				return err
			}
			if err = passiveIncident(tx, row, id, e); err != nil {
				return err
			}
		}
		return nil
	})
}
func (r *passiveRepo) List(ctx context.Context, in domain.PassiveQuery) ([]domain.PassiveRecord, error) {
	rows := []domain.PassiveRecord{}
	q := r.db.WithContext(ctx).Table("mon_passive_record").Select(`mon_passive_record.*,
 coalesce((SELECT duplicates FROM mon_passive_receipt r WHERE r.id=mon_passive_record.id),0) AS duplicates,
 (SELECT version FROM mon_passive_policy p WHERE p.id=mon_passive_record.revision) AS version`).Where("protocol=?", in.Protocol)
	if in.Node != uuid.Nil {
		q = q.Where("node=?", in.Node)
	}
	if in.ID != uuid.Nil {
		q = q.Where("id=?", in.ID)
	}
	if in.Source != "" {
		q = q.Where("source=?", in.Source)
	}
	if in.Status != "" {
		q = q.Where("status=?", in.Status)
	}
	if in.OID != "" {
		q = q.Where("sample->>'oid'=?", in.OID)
	}
	if in.Search != "" {
		q = q.Where("strpos(lower(sample::text),lower(?))>0", in.Search)
	}
	if !in.Before.IsZero() && in.BeforeID != uuid.Nil {
		q = q.Where("(received,id)<(?,?)", in.Before, in.BeforeID)
	} else if !in.Before.IsZero() {
		q = q.Where("received<?", in.Before)
	}
	err := q.Order("received DESC,id DESC").Limit(50).Find(&rows).Error
	return rows, err
}
func (r *passiveRepo) Cleanup(ctx context.Context) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("DELETE FROM mon_passive_quota WHERE window_start<now()-interval '1 day'").Error; err != nil {
			return err
		}
		return tx.Exec("DELETE FROM mon_passive_receipt WHERE id IN (SELECT id FROM mon_passive_receipt WHERE received<now()-interval '90 days' LIMIT 5000)").Error
	})
}
