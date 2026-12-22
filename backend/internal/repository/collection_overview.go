package repository

import (
	"context"
	"database/sql"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"infranexus/internal/domain"
	"slices"
	"time"
)

type overviewRepository struct{ db *gorm.DB }

func NewCollectionOverviewRepository(db *gorm.DB) domain.CollectionOverviewRepository {
	return &overviewRepository{db}
}

// The service enumerates enabled capabilities itself. Avoid materializing
// a placeholder per device/capability when neither observation exists.
const overviewChecks = `SELECT b.device_id,c.capability,s.observed_at AS sample,t.started_at AS attempt,t.state,t.reason
 FROM mon_endpoint_device b JOIN mon_endpoint e ON e.id=b.endpoint_id
 CROSS JOIN (VALUES ('probe'),('health'),('performance'),('configuration'),('alerts')) c(capability)
 LEFT JOIN LATERAL (
 SELECT started_at,state,reason FROM mon_poll_task
 WHERE device_id=b.device_id AND endpoint_id=e.id AND version=e.version AND capability=c.capability
 AND actor_id IS NULL AND started_at IS NOT NULL AND state IN ('succeeded','failed','expired')
 ORDER BY started_at DESC,id DESC LIMIT 1
 ) t ON true
 LEFT JOIN (mon_sample s JOIN mon_poll_task src ON src.id=s.task_id)
 ON s.device_id=b.device_id AND s.capability=c.capability AND src.endpoint_id=e.id AND src.version=e.version
 WHERE b.is_default AND b.managed AND e.enabled AND b.device_id IN ? AND (t.started_at IS NOT NULL OR s.observed_at IS NOT NULL)`

func (r *overviewRepository) Snapshot(ctx context.Context, q domain.OverviewQuery, from, at time.Time) (out domain.OverviewSnapshot, err error) {
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var ids []uuid.UUID
		if e := tx.Raw(`SELECT d.id FROM ast_device d JOIN ast_device_model_revision v ON v.id=d.device_model_revision_id
 JOIN ast_device_model m ON m.id=v.model_id AND m.deleted_at IS NULL WHERE d.lifecycle_state IN ('in_service','pre_offline') AND m.category IN ('fc_switch','storage','server') ORDER BY d.id`).Scan(&ids).Error; e != nil {
			return e
		}
		out.Devices = make([]domain.CollectionDevice, 0, len(ids))
		control := NewCollectionControlRepository(tx)
		for batch := range slices.Chunk(ids, 500) {
			devices, e := control.Devices(ctx, batch)
			if e != nil {
				return e
			}
			out.Devices = append(out.Devices, devices...)
			var checks []domain.OverviewCheck
			if e = tx.Raw(overviewChecks, batch).Scan(&checks).Error; e != nil {
				return e
			}
			out.Checks = append(out.Checks, checks...)
		}
		var e error
		if out.Policies, e = NewPollRepository(tx).Policies(ctx); e != nil {
			return e
		}
		if e = tx.Raw(`SELECT e.node_id,e.state,e.generation,e.decided_at AS approved_at,e.group_name,e.certificate,n.name,n.last_heartbeat_at,n.queue_depth,n.queue_delta,n.backlog_since
 FROM mon_enrollment e JOIN mon_executor n ON n.id=e.node_id WHERE e.state='approved'`).Scan(&out.Satellites).Error; e != nil {
			return e
		}
		if q.View != "platform" {
			if e = capacitySnapshot(tx, &out, at); e != nil {
				return e
			}
			if e = tx.Raw(`SELECT state, floor(extract(epoch FROM (finished_at-?::timestamptz)) / ?)::int bucket,count(*) n
 FROM mon_poll_task WHERE finished_at>=? AND finished_at<? GROUP BY state,bucket
 UNION ALL SELECT state,-1,count(*) FROM mon_poll_task WHERE state IN ('queued','running') GROUP BY state`, from, q.Minutes*5, from, at).Scan(&out.Counts).Error; e != nil {
				return e
			}
		}
		if e = tx.Raw(`SELECT s.node_id,s.sampled_at AS at,s.depth,s.cpu AS run_cpu,s.heap AS run_heap,s.goroutines AS run_goroutines,
 s.free_bytes AS run_free,s.lag_ms AS run_lag,s.skipped AS run_skipped,s.merged AS run_merged,s.since AS run_since,s.sampled_at AS run_at
 FROM mon_runtime_sample s JOIN mon_executor n ON n.id=s.node_id AND n.boot_id=s.boot
 JOIN mon_enrollment e ON e.node_id=n.id AND e.generation=s.generation AND e.state='approved'
 ORDER BY s.node_id,s.sampled_at`).Scan(&out.Samples).Error; e != nil {
			return e
		}
		if q.View == "platform" {
			if out.AlertPolicy, e = currentPolicy(tx); e != nil {
				return e
			}
			if q.IncludeBudget && out.AlertPolicy.Config.Storage.BudgetMiB == 0 {
				if e = tx.Table("mon_capacity_sample").Select("at,database_bytes").Where("at<=?", at).Order("at DESC").Limit(169).Find(&out.CapacityHistory).Error; e != nil {
					return e
				}
				out.Capacity = &domain.TaskCapacity{}
			}
			if e = tx.Raw("SELECT id FROM mon_executor WHERE kind='center'").Row().Scan(&out.CenterID); e != nil {
				return e
			}
			return tx.Raw(`SELECT coalesce(t.satellite_id,?::uuid) AS node_id,count(*) AS total,count(*) FILTER(WHERE t.state='succeeded') AS success,max(t.finished_at) AS latest
 FROM mon_poll_task t WHERE t.actor_id IS NULL AND t.state IN ('succeeded','failed','expired')
 AND t.finished_at>=? AND t.finished_at<? AND t.started_at>=?
 AND (t.satellite_id IS NULL OR EXISTS (SELECT FROM mon_enrollment e WHERE e.node_id=t.satellite_id AND e.generation=t.satellite_generation AND e.state='approved'))
 GROUP BY t.satellite_id`, out.CenterID, from, at, from).Scan(&out.Rates).Error
		}
		if e = tx.Raw(`SELECT CASE WHEN grouping(satellite_id)=1 THEN 'all' ELSE coalesce(satellite_id::text,'center') END AS node,
 count(*) AS count,percentile_disc(0.50) WITHIN GROUP(ORDER BY duration_ms) AS p50,
 percentile_disc(0.95) WITHIN GROUP(ORDER BY duration_ms) AS p95,
 percentile_disc(0.99) WITHIN GROUP(ORDER BY duration_ms) AS p99,
 count(*) FILTER(WHERE duration_ms<1000) AS fast,
 count(*) FILTER(WHERE duration_ms>=1000 AND duration_ms<5000) AS normal,
 count(*) FILTER(WHERE duration_ms>=5000 AND duration_ms<30000) AS slow,
 count(*) FILTER(WHERE duration_ms>=30000) AS long
 FROM mon_poll_task WHERE finished_at>=? AND finished_at<? AND duration_ms IS NOT NULL AND state IN ('succeeded','failed','expired')
 GROUP BY GROUPING SETS ((),(satellite_id))`, from, at).Scan(&out.Durations).Error; e != nil {
			return e
		}
		if q.View != "tasks" {
			return nil
		}
		var db *gorm.DB
		id, parseErr := uuid.Parse(q.Search)
		if parseErr == nil && id.String() == q.Search {
			db = tx.Table("mon_task_log AS t").Where("t.id=?", id)
		} else {
			db = tx.Table("mon_poll_task AS t").Where("((t.finished_at>=? AND t.finished_at<?) OR t.state IN ('queued','running'))", from, at)
			if q.Search != "" {
				db = db.Where("strpos(lower(d.asset_code),lower(?))>0", q.Search)
			}
		}
		db = db.Joins("JOIN ast_device d ON d.id=t.device_id")
		if q.Device != "" {
			db = db.Where("t.device_id=?", q.Device)
		}

		if q.Capability != "" {
			db = db.Where("t.capability=?", q.Capability)
		}
		if q.Node == "center" {
			db = db.Where("t.satellite_id IS NULL")
		} else if q.Node != "" {
			db = db.Where("t.satellite_id=?", q.Node)
		}
		switch q.Filter {
		case "errors":
			db = db.Where("t.state IN ('failed','expired')")
		case "active":
			db = db.Where("t.state IN ('queued','running')")
		case "":
		default:
			db = db.Where("t.state=?", q.Filter)
		}
		if e = db.Session(&gorm.Session{}).Count(&out.Total).Error; e != nil {
			return e
		}
		return db.Joins("JOIN ast_device_model_revision v ON v.id=d.device_model_revision_id JOIN ast_device_model m ON m.id=v.model_id LEFT JOIN mon_executor n ON n.id=t.satellite_id").Select(`t.id,t.duration_ms,t.device_id,d.asset_code asset,m.category,CASE WHEN t.satellite_id IS NULL THEN '中心' ELSE coalesce(n.name,'历史卫星') END node,t.capability,t.state,t.reason,t.actor_id IS NOT NULL AS manual,t.queued_at AS queued,t.started_at AS started,t.finished_at AS finished`).Order("coalesce(t.finished_at,t.queued_at) DESC,t.id DESC").Limit(q.Size).Offset((q.Page - 1) * q.Size).Scan(&out.Tasks).Error
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	return
}
