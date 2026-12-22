package repository

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"infranexus/internal/domain"
)

type taskArchive struct{ db *gorm.DB }

func NewTaskArchiveRepository(db *gorm.DB) domain.TaskArchiveRepository { return &taskArchive{db} }

// The only identifiers interpolated into partition DDL are UTC digits
// generated from a database timestamp. Never accept a relation name from a client.
func archivePartition(day time.Time) string { return "mon_task_d" + day.UTC().Format("20060102") }

const archiveCandidates = `SELECT id,finished_at FROM mon_poll_task
 WHERE actor_id IS NULL AND finished_at IS NOT NULL AND state IN ('succeeded','failed','expired','canceled')
 AND coalesce(archive_retry,finished_at) < ?
 ORDER BY coalesce(archive_retry,finished_at),id LIMIT ? FOR UPDATE SKIP LOCKED`

// Data-modifying CTEs use disjoint sets of locked IDs. Removal, packing and
// daily counters commit together. Immutable references are pinned permanently;
// live panel and address selections are reconsidered after another day.
const classifyTasks = `WITH classified AS MATERIALIZED (
 SELECT t.id, CASE
 WHEN EXISTS(SELECT FROM mon_fos_event WHERE task_id=t.id)
 OR EXISTS(SELECT FROM mon_hardware_history WHERE task_id=t.id)
 OR EXISTS(SELECT FROM mon_observed_config WHERE task_id=t.id)
 OR EXISTS(SELECT FROM mon_incident_history WHERE source='health' AND incident_id IS NOT NULL AND evidence=t.id)
 THEN 'infinity'::timestamptz
 WHEN EXISTS(SELECT FROM mon_sample WHERE task_id=t.id)
 OR (t.started_at IS NOT NULL AND t.state IN ('succeeded','failed','expired') AND t.id=(
 SELECT n.id FROM mon_poll_task n WHERE n.actor_id IS NULL AND n.started_at IS NOT NULL AND n.state IN ('succeeded','failed','expired')
 AND n.device_id=t.device_id AND n.endpoint_id=t.endpoint_id AND n.version=t.version AND n.capability=t.capability ORDER BY n.started_at DESC,n.id DESC LIMIT 1))
 OR (t.capability='probe' AND t.state IN ('succeeded','failed') AND t.id=(
 SELECT n.id FROM mon_poll_task n WHERE n.capability='probe' AND n.state IN ('succeeded','failed') AND n.started_at IS NOT NULL
 AND n.device_id=t.device_id AND n.endpoint_id=t.endpoint_id AND n.version=t.version ORDER BY n.started_at DESC,n.id DESC LIMIT 1))
 OR (t.address_id IS NOT NULL AND t.state='succeeded' AND t.id=(
 SELECT n.id FROM mon_poll_task n WHERE n.endpoint_id=t.endpoint_id AND n.version=t.version
 AND n.state='succeeded' AND n.address_id IS NOT NULL ORDER BY n.finished_at DESC,n.id DESC LIMIT 1))
 THEN ?::timestamptz END AS retry
 FROM mon_poll_task t WHERE t.id IN ?
), held AS (
 UPDATE mon_poll_task t SET archive_retry=c.retry FROM classified c WHERE t.id=c.id AND c.retry IS NOT NULL
)
 SELECT id FROM classified WHERE retry IS NULL`

const moveTasks = `WITH moved AS (
 DELETE FROM mon_poll_task WHERE id IN ? RETURNING *
), packed AS (
 INSERT INTO mon_task_archive(id,finished_at,device_id,endpoint_id,version,queued_at,started_at,deadline,duration_ms,satellite_id,satellite_generation,address_id,capability,state,reason,request_id,fingerprint,result_digest)
 SELECT id,finished_at,device_id,endpoint_id,version,queued_at,started_at,deadline,duration_ms,satellite_id,satellite_generation,address_id,capability,state,reason,request_id,mon_pack_value(fingerprint),mon_pack_value(result_digest) FROM moved
 RETURNING state
), counts AS (
 UPDATE mon_archive_day SET moved=moved+(SELECT count(*) FROM packed),
 failures=failures+(SELECT count(*) FROM packed WHERE state IN ('failed','expired')),last_move=?
 WHERE day=?::date AND removed_at IS NULL AND EXISTS(SELECT FROM packed)
)
SELECT count(*) FROM packed`

func moveBatch(tx *gorm.DB, at time.Time, limit int, out *domain.ArchiveRun) error {
	var rows []struct {
		ID         uuid.UUID
		FinishedAt time.Time
	}
	if err := tx.Raw(archiveCandidates, at.Add(-24*time.Hour), limit).Scan(&rows).Error; err != nil {
		return err
	}
	if len(rows) == 0 {
		return nil
	}
	day := rows[0].FinishedAt.UTC().Truncate(24 * time.Hour)
	end := day.Add(24 * time.Hour)
	ids := make([]uuid.UUID, 0, len(rows))
	for _, r := range rows {
		if !r.FinishedAt.Before(day) && r.FinishedAt.Before(end) {
			ids = append(ids, r.ID)
		}
	}
	out.Scanned = int64(len(rows))
	var movable []uuid.UUID
	if err := tx.Raw(classifyTasks, at, ids).Scan(&movable).Error; err != nil || len(movable) == 0 {
		return err
	}
	key := day.Format(time.DateOnly)
	res := tx.Exec(`INSERT INTO mon_archive_day(id,day,moved,failures,last_move) VALUES(gen_random_uuid(),?::date,0,0,?)
 ON CONFLICT(day) WHERE removed_at IS NULL DO NOTHING`, key, at)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected > 0 {
		ddl := fmt.Sprintf("CREATE TABLE %s PARTITION OF mon_task_archive FOR VALUES FROM ('%s 00:00:00+00') TO ('%s 00:00:00+00')", archivePartition(day), key, end.Format(time.DateOnly))
		if err := tx.Exec(ddl).Error; err != nil {
			return err
		}
	}
	if err := tx.Raw(moveTasks, movable, at, key).Row().Scan(&out.Moved); err != nil {
		return err
	}
	if out.Moved != int64(len(movable)) {
		return fmt.Errorf("archive count mismatch")
	}
	return nil
}

func expireArchive(tx *gorm.DB, at time.Time, days int, out *domain.ArchiveRun) error {
	var row struct {
		Day   time.Time
		Moved int64
	}
	// Only complete days are eligible. Give a newly archived backlog another
	// day before retiring its partition, even after a long interruption.
	res := tx.Raw(`SELECT day,moved FROM mon_archive_day WHERE removed_at IS NULL AND day<?::date AND last_move<? ORDER BY day LIMIT 1 FOR UPDATE`, at.AddDate(0, 0, -days).Format(time.DateOnly), at.Add(-24*time.Hour)).Scan(&row)
	if res.Error != nil || res.RowsAffected == 0 {
		return res.Error
	}
	name := archivePartition(row.Day)
	var valid bool
	if err := tx.Raw(`SELECT EXISTS(SELECT FROM pg_inherits WHERE inhparent='mon_task_archive'::regclass AND inhrelid=to_regclass(?))`, name).Scan(&valid).Error; err != nil {
		return err
	}
	if !valid {
		return fmt.Errorf("unexpected task archive partition")
	}
	if err := tx.Exec("DROP TABLE " + name).Error; err != nil {
		return err
	}
	out.Removed = row.Moved
	return tx.Exec("UPDATE mon_archive_day SET removed_at=? WHERE day=?::date AND removed_at IS NULL", at, row.Day.Format(time.DateOnly)).Error
}

func (r *taskArchive) Maintain(ctx context.Context, at time.Time, enabled bool, days, limit int) (out domain.ArchiveRun, err error) {
	at = at.UTC()
	if days < 30 || days > 365 || limit < 1 || limit > 5000 {
		return out, fmt.Errorf("invalid task archive limits")
	}
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var locked bool
		if e := tx.Raw("SELECT pg_try_advisory_xact_lock(730021)").Scan(&locked).Error; e != nil || !locked {
			return e
		}
		if e := tx.Exec("SET LOCAL lock_timeout='750ms'").Error; e != nil {
			return e
		}
		if enabled {
			if e := expireArchive(tx, at, days, &out); e != nil {
				return e
			}
			if e := moveBatch(tx, at, limit, &out); e != nil {
				return e
			}
		}
		return sampleCapacity(tx, at)
	})
	if err != nil {
		return domain.ArchiveRun{}, err
	}
	return out, nil
}

func sampleCapacity(tx *gorm.DB, at time.Time) error {
	hour := at.Truncate(time.Hour)
	var sampled bool
	if err := tx.Raw("SELECT EXISTS(SELECT FROM mon_capacity_sample WHERE at=?)", hour).Scan(&sampled).Error; err != nil || sampled {
		return err
	}
	if err := tx.Exec(`INSERT INTO mon_capacity_sample(id,at,database_bytes,hot_bytes,archive_bytes,index_bytes)
 SELECT gen_random_uuid(),?,pg_database_size(current_database()),pg_total_relation_size('mon_poll_task'),
 coalesce(sum(pg_total_relation_size(inhrelid)),0),pg_indexes_size('mon_poll_task')+coalesce(sum(pg_indexes_size(inhrelid)),0)
 FROM pg_inherits WHERE inhparent='mon_task_archive'::regclass`, hour).Error; err != nil {
		return err
	}
	return tx.Exec("DELETE FROM mon_capacity_sample WHERE at<?", hour.AddDate(0, 0, -90)).Error
}

func capacitySnapshot(tx *gorm.DB, out *domain.OverviewSnapshot, at time.Time) error {
	if err := tx.Table("mon_capacity_sample").Where("at<=?", at).Order("at desc").Limit(169).Find(&out.CapacityHistory).Error; err != nil {
		return err
	}
	if len(out.CapacityHistory) == 0 {
		return nil
	}
	c := &domain.TaskCapacity{}
	if err := tx.Raw(`SELECT coalesce(sum(moved) FILTER(WHERE removed_at IS NULL),0) AS archived,coalesce(sum(moved) FILTER(WHERE removed_at IS NOT NULL),0) AS expired,max(last_move) FILTER(WHERE moved>0) last_move,max(removed_at) last_cleanup FROM mon_archive_day`).Scan(c).Error; err != nil {
		return err
	}
	if err := tx.Raw(`SELECT to_char(day,'YYYY-MM-DD') AS day,moved,failures,removed_at FROM mon_archive_day ORDER BY coalesce(removed_at,last_move) DESC,id LIMIT 7`).Scan(&c.Recent).Error; err != nil {
		return err
	}
	out.Capacity = c
	return nil
}
