package bootstrap

import (
	"os"
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/domain"
	"infranexus/internal/repository"
)

// Compress time, not rows. Measure completed task rows plus their actual
// indexes separately from short-lived node telemetry and Timescale payloads.
func TestCollectionStorageGrowth(t *testing.T) {
	if os.Getenv("INFRANEXUS_C14") != "1" {
		t.Skip("dedicated scale database")
	}
	f, d := pollFixture(t)
	db := f.container.DB
	node := uuid.New()
	if err := db.Exec(`INSERT INTO mon_executor(id,kind,name,registration_status,public_key_fingerprint) VALUES(?,'satellite','growth','approved','growth')`, node).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO mon_enrollment(id,node_id,generation,request_digest,csr,ca_fingerprint,key_fingerprint,state,requested_at,expires_at,decided_at,group_name)
 VALUES(gen_random_uuid(),?,1,'growth','','fixture','fixture','approved',now(),now()+interval '1 hour',now(),'test')`, node).Error; err != nil {
		t.Fatal(err)
	}
	repo := repository.NewSatelliteRepository(db)
	start := time.Now().UTC().Truncate(24 * time.Hour).Add(-24 * time.Hour)
	boot := uuid.New()
	for i := range 1000 {
		if i%200 == 0 {
			boot = uuid.New()
		}
		at := start.Add(time.Duration(i) * 10 * time.Second)
		if err := repo.Heartbeat(t.Context(), domain.SatelliteIdentity{NodeID: node, Generation: 1}, domain.Heartbeat{BootID: boot, Sequence: int64(i + 1), Time: at, Version: "test"}, at); err != nil {
			t.Fatal(err)
		}
	}
	var retained int
	var oldest time.Time
	if err := db.Raw("SELECT count(*),min(sampled_at) FROM mon_runtime_sample WHERE node_id=?", node).Row().Scan(&retained, &oldest); err != nil || retained != 31 || !oldest.Equal(start.Add(9690*time.Second)) {
		t.Fatal("telemetry retention", retained, oldest, err)
	}
	var previous int64
	for _, day := range []int{0, 1, 7, 30} {
		if day > 0 {
			res := db.Exec(`INSERT INTO mon_poll_task(id,device_id,endpoint_id,version,capability,fingerprint,state,queued_at,started_at,deadline,finished_at,duration_ms,satellite_id,satellite_generation,result_digest,address_id)
 SELECT gen_random_uuid(),b.device_id,b.endpoint_id,e.version,p.capability,repeat('a',64),'succeeded',s,s,s+p.timeout_seconds*interval '1 second',s+interval '0.25 seconds',250,?::uuid,1,repeat('b',64),?::uuid
 FROM mon_endpoint_device b JOIN mon_endpoint e ON b.endpoint_id=e.id CROSS JOIN mon_poll_policy p
 CROSS JOIN LATERAL generate_series(?::timestamptz,?::timestamptz-interval '1 second',p.interval_seconds*interval '1 second') s
 WHERE p.scope='global' AND p.enabled AND b.device_id=? AND b.is_default`, node, d.Addresses[0].ID, start.Add(time.Duration(previous-30)*24*time.Hour), start.Add(time.Duration(day-30)*24*time.Hour), d.DeviceID)
			if res.Error != nil {
				t.Fatal(res.Error)
			}
		}
		var rows, size, indexes int64
		if err := db.Raw("SELECT count(*),pg_total_relation_size('mon_poll_task'),pg_indexes_size('mon_poll_task') FROM mon_poll_task").Row().Scan(&rows, &size, &indexes); err != nil || rows != 6052*int64(day) {
			t.Fatal("unexpected task volume", rows, err)
		}
		t.Logf("synthetic_days=%d tasks=%d task_and_index_bytes=%d indexes_bytes=%d telemetry_retained=%d", day, rows, size, indexes, retained)
		previous = int64(day)
	}

	started := time.Now()
	repoArchive := repository.NewTaskArchiveRepository(db)
	var moved int64
	for batch := range 100 {
		result, err := repoArchive.Maintain(t.Context(), start.Add(25*time.Hour), true, 30, 5000)
		if err != nil {
			t.Fatal("archive", batch, err)
		}
		moved += result.Moved
		if result.Scanned == 0 {
			break
		}
	}
	var actual, size, indexes, partitions, hot int64
	if err := db.Raw("SELECT count(*) FROM mon_task_archive").Row().Scan(&actual); err != nil || actual != moved || actual != 181555 {
		t.Fatal("archive total", actual, moved, err)
	}
	if err := db.Raw("SELECT count(*) FROM mon_poll_task").Row().Scan(&hot); err != nil || hot != 5 {
		t.Fatal("hot tasks", hot, err)
	}
	if err := db.Raw("SELECT count(*),sum(pg_total_relation_size(inhrelid)),sum(pg_indexes_size(inhrelid)) FROM pg_inherits WHERE inhparent='mon_task_archive'::regclass").Row().Scan(&partitions, &size, &indexes); err != nil || partitions != 30 {
		t.Fatal("partition count", partitions, err)
	}
	t.Logf("archived=%d retained=%d partitions=%d archive_bytes=%d index_bytes=%d elapsed=%v", actual, hot, partitions, size, indexes, time.Since(started))
	if size > 64<<20 || time.Since(started) > 180*time.Second {
		t.Fatal("archive budget")
	}
}
