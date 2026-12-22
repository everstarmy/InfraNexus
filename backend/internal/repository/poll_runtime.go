package repository

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

type polls struct {
	db        *gorm.DB
	timescale bool
}

func NewPollRepository(db *gorm.DB) domain.PollRepository { return &polls{db: db} }
func NewMetricPollRepository(db *gorm.DB) domain.PollRepository {
	return &polls{db: db, timescale: true}
}

func (r *polls) Policies(ctx context.Context) ([]domain.PollPolicy, error) {
	var rows []domain.PollPolicy
	err := r.db.WithContext(ctx).Table("mon_poll_policy").Order("scope, capability").Find(&rows).Error
	return rows, err
}

func (r *polls) SetPolicy(ctx context.Context, actor uuid.UUID, p domain.PollPolicy) error {
	db := r.db.WithContext(ctx)
	var result *gorm.DB
	if p.Version == 0 {
		result = db.Exec("INSERT INTO mon_poll_policy(id,scope,capability,enabled,interval_seconds,timeout_seconds,actor_id) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING", uuid.New(), p.Scope, p.Capability, p.Enabled, p.IntervalSeconds, p.TimeoutSeconds, actor)
	} else {
		result = db.Exec("UPDATE mon_poll_policy SET enabled=?,interval_seconds=?,timeout_seconds=?,actor_id=?,updated_at=now(),version=version+1 WHERE scope=? AND capability=? AND version=?", p.Enabled, p.IntervalSeconds, p.TimeoutSeconds, actor, p.Scope, p.Capability, p.Version)
	}
	return requireSingleChange(result)
}

func requireSingleChange(res *gorm.DB) error {
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return apperr.ErrResourceConflict
	}
	return nil
}

func (r *polls) Candidates(ctx context.Context) ([]uuid.UUID, error) {
	var ids []uuid.UUID
	err := r.db.WithContext(ctx).Raw(`SELECT l.device_id FROM mon_endpoint_device l JOIN mon_endpoint e ON l.endpoint_id=e.id
 JOIN mon_executor n ON n.id=e.executor_id WHERE l.is_default AND l.managed AND e.enabled AND n.kind='center' AND n.registration_status='approved' ORDER BY l.device_id`).Scan(&ids).Error
	return ids, err
}

func (r *polls) Serial(ctx context.Context, id uuid.UUID) (string, error) {
	var serial string
	err := r.db.WithContext(ctx).Raw("SELECT serial_number FROM ast_device WHERE id=?", id).Scan(&serial).Error
	return serial, err
}

func (r *polls) Enqueue(ctx context.Context, t domain.PollRecord) (domain.PollRecord, error) {
	db := r.db.WithContext(ctx)
	res := db.Exec(`INSERT INTO mon_poll_task(id,device_id,endpoint_id,version,capability,fingerprint,actor_id,request_id,state,queued_at,deadline,satellite_id,satellite_generation)
 VALUES(?,?,?,?,?,?,?,?,'queued',?,?,?,?) ON CONFLICT DO NOTHING`, t.ID, t.DeviceID, t.EndpointID, t.Version, t.Capability, t.Fingerprint, t.ActorID, t.RequestID, t.QueuedAt, t.Deadline, t.SatelliteID, t.SatelliteGeneration)
	if res.Error != nil || res.RowsAffected == 1 {
		return t, res.Error
	}
	var old domain.PollRecord
	result := db.Table("mon_poll_task").Where("endpoint_id=? AND capability=? AND actor_id=? AND fingerprint=? AND state IN ('queued','running') AND deadline>now()", t.EndpointID, t.Capability, t.ActorID, t.Fingerprint).Take(&old)
	if result.Error == gorm.ErrRecordNotFound {
		return old, apperr.ErrResourceConflict
	}
	return old, result.Error
}

func (r *polls) Task(ctx context.Context, actor, id uuid.UUID) (domain.PollRecord, error) {
	var t domain.PollRecord
	err := r.db.WithContext(ctx).Table("mon_poll_task").Where("id=? AND actor_id=?", id, actor).Take(&t).Error
	if err == gorm.ErrRecordNotFound {
		return t, apperr.ErrPermissionDenied
	}
	return t, err
}

func (r *polls) Pending(ctx context.Context) ([]domain.PollRecord, error) {
	db := r.db.WithContext(ctx)
	if err := r.Expire(ctx); err != nil {
		return nil, err
	}
	var rows []domain.PollRecord
	err := db.Table("mon_poll_task").Where("state='queued' AND satellite_id IS NULL").Order("queued_at,id").Find(&rows).Error
	return rows, err
}

func lockSatellite(tx *gorm.DB, t domain.PollRecord) error {
	if t.SatelliteID != nil {
		var allowed bool
		if err := tx.Raw(`SELECT true FROM mon_enrollment a JOIN mon_executor n ON n.id=a.node_id JOIN mon_endpoint e ON e.executor_id=n.id WHERE a.node_id=? AND a.generation=? AND a.state='approved' AND n.registration_status='approved' AND e.id=? AND e.version=? AND e.enabled FOR SHARE OF a,n,e`, *t.SatelliteID, t.SatelliteGeneration, t.EndpointID, t.Version).Scan(&allowed).Error; err != nil {
			return err
		}
		if !allowed {
			return apperr.ErrPermissionDenied
		}
	}

	return nil
}

func (r *polls) Start(ctx context.Context, t domain.PollRecord) error {
	db := r.db.WithContext(ctx)
	if t.SatelliteID == nil {
		return startPoll(db, t)
	}
	return db.Transaction(func(tx *gorm.DB) error {
		if err := lockSatellite(tx, t); err != nil {
			return err
		}
		return startPoll(tx, t)
	})
}

func startPoll(db *gorm.DB, t domain.PollRecord) error {
	if t.ActorID == nil {
		return requireSingleChange(db.Exec(`INSERT INTO mon_poll_task(id,device_id,endpoint_id,version,capability,fingerprint,state,queued_at,started_at,deadline,satellite_id,satellite_generation)
 VALUES(?,?,?,?,?,?,'running',?,?,?,?,?) ON CONFLICT DO NOTHING`, t.ID, t.DeviceID, t.EndpointID, t.Version, t.Capability, t.Fingerprint, t.QueuedAt, t.StartedAt, t.Deadline, t.SatelliteID, t.SatelliteGeneration))
	}
	return requireSingleChange(db.Exec("UPDATE mon_poll_task SET state='running',started_at=?,deadline=? WHERE id=? AND state='queued' AND deadline>now()", t.StartedAt, t.Deadline, t.ID))
}

func (r *polls) End(ctx context.Context, t domain.PollRecord, result domain.PollResult) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockSatellite(tx, t); err != nil {
			return err
		}
		if t.Backfill {
			// Historical results never take the running slot from an online job.
			if err := requireSingleChange(tx.Exec(`INSERT INTO mon_poll_task(id,device_id,endpoint_id,version,capability,fingerprint,state,queued_at,started_at,deadline,satellite_id,satellite_generation)
 VALUES(?,?,?,?,?,?,'queued',?,?,?,?,?) ON CONFLICT DO NOTHING`, t.ID, t.DeviceID, t.EndpointID, t.Version, t.Capability, t.Fingerprint, t.QueuedAt, t.StartedAt, t.Deadline, t.SatelliteID, t.SatelliteGeneration)); err != nil {
				return err
			}
		}
		expected := "running"
		if t.StartedAt == nil || t.Backfill {
			expected = "queued"
		}
		if result.Observation != nil || result.Events != nil || !result.ObservedAt.IsZero() && t.State == "succeeded" {
			var adapter string
			if err := tx.Raw(`SELECT a.code FROM mon_endpoint e JOIN mon_adapter a ON a.id=e.adapter_id JOIN mon_endpoint_device l ON l.endpoint_id=e.id
 JOIN ast_device d ON d.id=l.device_id WHERE l.device_id=? AND l.is_default AND l.managed AND e.enabled AND e.id=? AND e.version=? FOR UPDATE OF d,e,l`, t.DeviceID, t.EndpointID, t.Version).Scan(&adapter).Error; err != nil {
				return err
			}
			if adapter == "" || adapter != "brocade.fos" && result.Observation != nil && result.Observation.Source != adapter {
				t.State, t.Reason = "canceled", "stale"
			} else {
				// Backfill valid history even when a newer point owns the live panel.
				if r.timescale && t.Capability == domain.Performance && result.Observation != nil && t.State == "succeeded" {
					var err error
					if adapter == "brocade.fos" {
						err = NewMetricRepository(tx).WriteFOS(ctx, t, *result.Observation)
					} else {
						err = writeGauges(tx, t, *result.Observation)
					}
					if err != nil {
						return err
					}
				}
				ok, err := storePollSample(ctx, tx, t, result)
				if err != nil {
					return err
				}
				if !ok {
					t.State, t.Reason = "canceled", "older_observation"
				}
			}
		}
		return requireSingleChange(tx.Exec("UPDATE mon_poll_task SET state=?,reason=?,address_id=?,result_digest=?,duration_ms=?,finished_at=now() WHERE id=? AND state=? AND (deadline>clock_timestamp() OR ?='expired')", t.State, t.Reason, t.AddressID, t.ResultDigest, t.DurationMS, t.ID, expected, t.State))
	})
}

func (r *polls) Expire(ctx context.Context) error {
	db := r.db.WithContext(ctx)
	return db.Exec(`UPDATE mon_poll_task SET state='expired',reason='timeout',finished_at=now() WHERE state IN ('queued','running') AND deadline<=now()`).Error
}

func (r *polls) RemoteIDs(ctx context.Context, node uuid.UUID) ([]uuid.UUID, error) {
	var ids []uuid.UUID
	err := r.db.WithContext(ctx).Raw(`SELECT l.device_id FROM mon_endpoint_device l JOIN mon_endpoint e ON e.id=l.endpoint_id
 WHERE l.is_default AND l.managed AND e.enabled AND e.executor_id=? ORDER BY l.device_id`, node).Scan(&ids).Error
	return ids, err
}

func (r *polls) RemoteTasks(ctx context.Context, i domain.SatelliteIdentity, id uuid.UUID) ([]domain.PollRecord, error) {
	var rows []domain.PollRecord
	table := "mon_poll_task"
	if id != uuid.Nil {
		table = "mon_task_log"
	}
	q := r.db.WithContext(ctx).Table(table).Where("satellite_id=? AND satellite_generation=?", i.NodeID, i.Generation)
	if id == uuid.Nil {
		q = q.Where("state='queued' AND deadline>now()")
	} else {
		q = q.Where("id=?", id)
	}
	err := q.Find(&rows).Error
	return rows, err
}
