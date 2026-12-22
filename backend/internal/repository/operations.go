package repository

import (
	"context"
	"github.com/google/uuid"
	"gorm.io/datatypes"
	"gorm.io/gorm"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/domain"
)

type opsRepo struct{ db *gorm.DB }

func NewOpsRepository(db *gorm.DB) domain.OpsRepository { return &opsRepo{db} }
func (r *opsRepo) List(ctx context.Context, offset int) (domain.OpsPage, error) {
	var p domain.OpsPage
	db := r.db.WithContext(ctx)
	if err := db.Raw("SELECT id,version,platform,digest,signature,actor FROM mon_release ORDER BY created_at DESC").Scan(&p.Releases).Error; err != nil {
		return p, err
	}
	err := db.Raw(`SELECT j.id,j.batch,j.node_id,j.generation,j.action,j.actor,j.created_at,j.expires_at,j.finished_at,j.release_id,j.report,CASE WHEN state IN ('queued','held') AND expires_at<=now() THEN 'expired' WHEN state='issued' AND expires_at<=now() THEN 'unknown' ELSE state END AS state FROM mon_operation j ORDER BY created_at DESC,id LIMIT 100 OFFSET ?`, offset).Scan(&p.Jobs).Error
	return p, err
}
func (r *opsRepo) Publish(ctx context.Context, v domain.SatelliteRelease, b []byte) error {
	return r.db.WithContext(ctx).Exec("INSERT INTO mon_release(id,version,platform,digest,signature,actor,request_id,artifact) VALUES(?,?,?,?,?,?,?,?)", uuid.New(), v.Version, v.Platform, v.Digest, v.Signature, v.Actor, requestmeta.RequestID(ctx), b).Error
}
func (r *opsRepo) Schedule(ctx context.Context, actor uuid.UUID, in domain.OpsInput) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		rid := requestmeta.RequestID(ctx)
		if err := tx.Exec("UPDATE mon_operation SET state=CASE WHEN state='issued' THEN 'unknown' ELSE 'expired' END WHERE state IN ('queued','held','issued') AND expires_at<=now()").Error; err != nil {
			return err
		}
		if in.Action == "promote" || in.Action == "cancel" {
			sql := "UPDATE mon_operation SET state='canceled',finished_at=now() WHERE batch=? AND state IN ('held','queued')"
			if in.Action == "promote" {
				sql = `UPDATE mon_operation SET state='queued' WHERE batch=? AND state='held' AND NOT EXISTS(SELECT FROM mon_operation WHERE batch=? AND state NOT IN ('held','succeeded'))`
			}
			args := []any{in.Batch}
			if in.Action == "promote" {
				args = append(args, in.Batch)
			}
			res := tx.Exec(sql, args...)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected == 0 {
				return apperr.ErrResourceConflict
			}
			return tx.Exec("INSERT INTO mon_operation_control(id,batch,actor,request_id,action) VALUES(?,?,?,?,?)", uuid.New(), in.Batch, actor, rid, in.Action).Error
		}
		batch := uuid.New()
		var release *uuid.UUID
		if in.Action == "upgrade" {
			release = &in.Release.ID
		}
		for index, target := range in.Targets {
			state := "queued"
			if in.Canary > 0 && index >= in.Canary {
				state = "held"
			}
			res := tx.Exec(`INSERT INTO mon_operation(id,batch,node_id,generation,action,release_id,state,actor,request_id,expires_at)
 SELECT ?,?,e.node_id,e.generation,?,?,?,?,?,now()+interval '30 minutes' FROM mon_enrollment e JOIN mon_executor n ON e.node_id=n.id
 WHERE e.node_id=? AND e.generation=? AND e.state='approved' AND n.registration_status='approved'
 AND (?::uuid IS NULL OR EXISTS(SELECT FROM mon_release WHERE id=?)) ON CONFLICT DO NOTHING`, uuid.New(), batch, in.Action, release, state, actor, rid, target.NodeID, target.Generation, release, release)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected != 1 {
				return apperr.ErrResourceConflict
			}
		}
		return nil
	})
}
func (r *opsRepo) Exchange(ctx context.Context, i domain.SatelliteIdentity, q domain.OpsRequest) (domain.OpsReply, error) {
	var out domain.OpsReply
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var valid bool
		if err := tx.Raw("SELECT EXISTS(SELECT FROM mon_enrollment WHERE node_id=? AND generation=? AND state='approved')", i.NodeID, i.Generation).Row().Scan(&valid); err != nil {
			return err
		}
		if !valid {
			return apperr.ErrPermissionDenied
		}
		if q.Result != "" {
			res := tx.Exec(`UPDATE mon_operation SET state=?,finished_at=now(),report=? WHERE id=? AND node_id=? AND generation=? AND state IN ('issued','unknown')
 AND (?<>'succeeded' OR (EXISTS(SELECT FROM mon_executor n WHERE n.id=mon_operation.node_id AND n.last_heartbeat_at>=mon_operation.created_at AND n.last_heartbeat_at>now()-interval '30 seconds' AND n.node_version=?)
 AND (release_id IS NULL OR EXISTS(SELECT FROM mon_release r WHERE r.id=mon_operation.release_id AND r.platform=? AND r.version=?))))`, q.Result, datatypes.NewJSONType(q.Report), q.ID, i.NodeID, i.Generation, q.Result, q.Report.Version, q.Report.Platform, q.Report.Version)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected == 0 {
				var done bool
				if err := tx.Raw("SELECT EXISTS(SELECT FROM mon_operation WHERE id=? AND node_id=? AND generation=? AND state=?)", q.ID, i.NodeID, i.Generation, q.Result).Row().Scan(&done); err != nil {
					return err
				}
				if !done {
					return apperr.ErrResourceConflict
				}
			}
			return nil
		}
		if q.ID == uuid.Nil {
			res := tx.Raw(`UPDATE mon_operation SET state='issued' WHERE node_id=? AND generation=? AND state='queued' AND expires_at>now() RETURNING *`, i.NodeID, i.Generation).Scan(&out.Job)
			if res.Error != nil || res.RowsAffected == 0 {
				return res.Error
			}
		} else {
			res := tx.Raw("SELECT * FROM mon_operation WHERE id=? AND node_id=? AND generation=? AND state='issued' AND action='upgrade' AND expires_at>now()", q.ID, i.NodeID, i.Generation).Scan(&out.Job)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected != 1 {
				return apperr.ErrPermissionDenied
			}
		}
		if out.Job.ReleaseID != nil {
			var v struct {
				domain.SatelliteRelease
				Data []byte
				Size int
			}
			res := tx.Raw("SELECT id,version,platform,digest,signature,substring(artifact FROM ? FOR 4194304) AS data,octet_length(artifact) AS size FROM mon_release WHERE id=?", q.Offset+1, *out.Job.ReleaseID).Scan(&v)
			if res.Error != nil {
				return res.Error
			}
			if len(v.Data) == 0 {
				return apperr.ErrParamInvalid
			}
			out.Release = v.SatelliteRelease
			out.Data = v.Data
			out.Last = q.Offset+len(v.Data) == v.Size
		}
		return nil
	})
	return out, err
}
