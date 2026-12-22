package repository

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	"gorm.io/gorm"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

type satellites struct{ db *gorm.DB }

func NewSatelliteRepository(db *gorm.DB) domain.SatelliteRepository { return &satellites{db} }

func (r *satellites) Submit(ctx context.Context, e domain.Enrollment) (domain.Enrollment, error) {
	var row domain.Enrollment
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("UPDATE mon_enrollment SET state='rejected',decided_at=? WHERE node_id=? AND state='pending' AND expires_at<=?", e.RequestedAt, e.NodeID, e.RequestedAt).Error; err != nil {
			return err
		}
		if err := tx.Exec(`INSERT INTO mon_enrollment(id,node_id,generation,request_digest,csr,ca_fingerprint,key_fingerprint,state,requested_at,expires_at)
 SELECT ?,?,coalesce(max(generation),0)+1,?,?,?,?,'pending',?,? FROM mon_enrollment WHERE node_id=? ON CONFLICT DO NOTHING`,
			e.ID, e.NodeID, e.RequestDigest, e.CSR, e.CAFingerprint, e.KeyFingerprint, e.RequestedAt, e.ExpiresAt, e.NodeID).Error; err != nil {
			return err
		}
		return readEnrollment(tx.Where("request_digest=? AND state='pending'", e.RequestDigest), &row)
	})
	return row, err
}

func readEnrollment(db *gorm.DB, e *domain.Enrollment) error {
	err := db.Table("mon_enrollment").Take(e).Error
	if err == gorm.ErrRecordNotFound {
		return apperr.ErrPermissionDenied
	}
	return err
}
func (r *satellites) Request(ctx context.Context, id uuid.UUID) (domain.Enrollment, error) {
	var e domain.Enrollment
	err := readEnrollment(r.db.WithContext(ctx).Where("id=?", id), &e)
	return e, err
}
func (r *satellites) Approve(ctx context.Context, e domain.Enrollment, a domain.SatelliteApproval, now time.Time) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		res := tx.Exec(`UPDATE mon_enrollment SET state='approved',decided_by=?,decided_at=?,certificate=?,group_name=?,networks=?,lease_hours=?
 WHERE id=? AND request_digest=? AND state='pending' AND expires_at>?`, a.ActorID, now, e.Certificate, a.Group, datatypes.NewJSONType(a.Networks), a.LeaseHours, e.ID, e.RequestDigest, now)
		if err := requireSingleChange(res); err != nil {
			return err
		}
		return requireSingleChange(tx.Exec(`INSERT INTO mon_executor(id,kind,name,registration_status,public_key_fingerprint)
 VALUES(?,'satellite',?,'approved',?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,registration_status='approved',
 public_key_fingerprint=excluded.public_key_fingerprint,version=mon_executor.version+1,last_heartbeat_at=NULL,heartbeat_sequence=0,node_version='',queue_depth=0,queue_delta=NULL,backlog_since=NULL,lease_until=NULL,free_bytes=0,boot_id=NULL,clock_offset_ms=NULL
 WHERE mon_executor.kind='satellite' AND mon_executor.registration_status='revoked'`, e.NodeID, a.Name, e.KeyFingerprint))
	})
}
func (r *satellites) Revoke(ctx context.Context, actor, id uuid.UUID, generation int64, now time.Time) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := requireSingleChange(tx.Exec("UPDATE mon_enrollment SET state='revoked',revoked_at=?,revoked_by=? WHERE node_id=? AND generation=? AND state='approved'", now, actor, id, generation)); err != nil {
			return err
		}
		if err := tx.Exec("UPDATE mon_endpoint SET enabled=false,version=version+1 WHERE executor_id=? AND enabled", id).Error; err != nil {
			return err
		}
		if err := tx.Exec("UPDATE mon_poll_task SET state='canceled',reason='revoked',finished_at=? WHERE satellite_id=? AND satellite_generation=? AND state IN ('running','queued')", now, id, generation).Error; err != nil {
			return err
		}
		if err := requireSingleChange(tx.Exec("UPDATE mon_executor SET registration_status='revoked',version=version+1 WHERE id=? AND kind='satellite' AND registration_status IN ('approved','disabled')", id)); err != nil {
			return err
		}
		return retirePlatform(tx, id, now)
	})
}
func (r *satellites) Active(ctx context.Context, id uuid.UUID) (domain.Enrollment, error) {
	var row domain.Enrollment
	err := readEnrollment(r.db.WithContext(ctx).Where(`node_id=? AND state='approved' AND EXISTS(SELECT 1 FROM mon_executor n
 WHERE n.id=mon_enrollment.node_id AND n.kind='satellite' AND n.registration_status='approved'
 AND n.public_key_fingerprint=mon_enrollment.key_fingerprint)`, id), &row)
	return row, err
}

func (r *satellites) Nodes(ctx context.Context) ([]domain.SatelliteNode, error) {
	rows := []domain.SatelliteNode{}
	err := r.db.WithContext(ctx).Raw(`SELECT e.id request_id,e.node_id,e.state,e.generation,e.key_fingerprint,e.requested_at,e.expires_at,e.certificate,e.lease_hours,n.lease_until,n.free_bytes,
 (SELECT count(DISTINCT b.device_id) FROM mon_endpoint_device b JOIN mon_endpoint p ON p.id=b.endpoint_id WHERE p.executor_id=n.id AND b.managed) devices,
 (SELECT count(*) FROM mon_poll_task t JOIN mon_endpoint p ON p.id=t.endpoint_id WHERE p.executor_id=n.id AND t.state IN ('queued','running')) active_tasks,
 (SELECT count(*) FROM mon_collection_gap g WHERE g.node_id=e.node_id AND g.generation=e.generation) gap_count,
 coalesce((SELECT jsonb_agg(g) FROM (SELECT id,task_id,capability,reason,observed_at FROM mon_collection_gap WHERE node_id=e.node_id AND generation=e.generation ORDER BY observed_at DESC LIMIT 20) g),'[]') recent_gaps,
 coalesce(e.networks,'[]') networks,e.group_name,n.name,n.last_heartbeat_at,n.node_version,n.queue_depth,n.queue_delta,n.backlog_since,n.clock_offset_ms
 FROM mon_enrollment e LEFT JOIN mon_executor n ON e.node_id=n.id AND e.state='approved'
 WHERE e.state IN ('approved','pending') ORDER BY e.requested_at DESC`).Scan(&rows).Error
	return rows, err
}

func (r *satellites) Reject(ctx context.Context, actor, id uuid.UUID, at time.Time) error {
	return requireSingleChange(r.db.WithContext(ctx).Exec("UPDATE mon_enrollment SET state='rejected',decided_at=?,decided_by=? WHERE id=? AND state='pending'", at, actor, id))
}

func (r *satellites) Heartbeat(ctx context.Context, i domain.SatelliteIdentity, h domain.Heartbeat, now time.Time) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := requireSingleChange(tx.Exec(`UPDATE mon_executor SET
 queue_delta=CASE WHEN boot_id=? AND last_heartbeat_at BETWEEN ? AND ? THEN ?::bigint-queue_depth END,
 backlog_since=CASE WHEN ?::bigint=0 THEN NULL WHEN boot_id=? AND last_heartbeat_at BETWEEN ? AND ? THEN coalesce(backlog_since,?) ELSE ? END,
 lease_until=?,free_bytes=?,last_heartbeat_at=?,heartbeat_sequence=?,boot_id=?,node_version=?,queue_depth=?,clock_offset_ms=?
 WHERE id=? AND registration_status='approved' AND kind='satellite' AND heartbeat_sequence<?
 AND EXISTS(SELECT 1 FROM mon_enrollment WHERE node_id=? AND generation=? AND state='approved')`,
			h.BootID, now.Add(-30*time.Second), now, h.QueueDepth,
			h.QueueDepth, h.BootID, now.Add(-30*time.Second), now, now, now,
			h.LeaseUntil, h.FreeBytes, now, h.Sequence, h.BootID, h.Version, h.QueueDepth, h.Time.Sub(now).Milliseconds(), i.NodeID, h.Sequence, i.NodeID, i.Generation)); err != nil {
			return err
		}
		// The preceding guarded executor update serializes writers per node.
		r := h.Runtime
		if r == nil {
			r = &domain.NodeRuntime{}
		}
		if err := tx.Exec(`INSERT INTO mon_runtime_sample(id,node_id,generation,boot,sampled_at,depth,free_bytes,cpu,heap,goroutines,lag_ms,skipped,merged,since)
  VALUES (gen_random_uuid(),?,?,?,?,?,?,?,?,?,?,?,?,?)`, i.NodeID, i.Generation, h.BootID, now, h.QueueDepth, h.FreeBytes, r.CPU, r.Heap, r.Goroutines, r.Lag, r.Skipped, r.Merged, r.Since).Error; err != nil {
			return err
		}
		if err := tx.Exec(`DELETE FROM mon_runtime_sample WHERE id IN (SELECT id FROM mon_runtime_sample WHERE node_id=? ORDER BY sampled_at DESC,id DESC OFFSET 31)`, i.NodeID).Error; err != nil {
			return err
		}
		for _, g := range h.Gaps {
			if err := tx.Exec(`INSERT INTO mon_collection_gap(id,node_id,generation,task_id,capability,reason,observed_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`, g.ID, i.NodeID, i.Generation, g.TaskID, g.Capability, g.Reason, g.ObservedAt).Error; err != nil {
				return err
			}
		}
		return nil
	})
}

func (r *satellites) Renew(ctx context.Context, e domain.Enrollment, der []byte, now time.Time) error {
	return requireSingleChange(r.db.WithContext(ctx).Exec("UPDATE mon_enrollment SET certificate=?,renewed_at=? WHERE id=? AND state='approved' AND certificate=?", der, now, e.ID, e.Certificate))
}
