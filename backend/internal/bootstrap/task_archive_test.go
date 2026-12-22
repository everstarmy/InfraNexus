package bootstrap

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/domain"
	"infranexus/internal/repository"
)

func TestTaskArchiveLifecycle(t *testing.T) {
	f, d := pollFixture(t)
	ctx := t.Context()
	db := f.container.DB
	repo := repository.NewTaskArchiveRepository(db)
	now := time.Now().UTC().Truncate(time.Hour)
	old := now.Add(-72 * time.Hour)
	node := uuid.New()
	digest := strings.Repeat("ac", 32)
	exec := func(q string, args ...any) {
		t.Helper()
		if err := db.Exec(q, args...).Error; err != nil {
			t.Fatal(err)
		}
	}
	exec("INSERT INTO mon_executor(id,kind,name,registration_status,public_key_fingerprint) VALUES(?,'satellite','fixture','approved','fixture')", node)
	add := func(at time.Time) uuid.UUID {
		id := uuid.New()
		exec(`INSERT INTO mon_poll_task(id,device_id,endpoint_id,version,capability,fingerprint,state,queued_at,started_at,deadline,finished_at,duration_ms,satellite_id,satellite_generation,result_digest)
 VALUES(?,?,?,1,'probe','legacy','succeeded',?,?,?,?,250,?,2,?)`, id, d.DeviceID, d.EndpointID, at, at, at.Add(time.Minute), at.Add(time.Second), node, digest)
		return id
	}
	plain, sample, alarm, hardware, config, manual, fos, latest := add(old), add(old), add(old), add(old), add(old), add(old), add(old), add(old.Add(time.Second))
	exec("UPDATE mon_poll_task SET actor_id=gen_random_uuid() WHERE id=?", manual)
	exec("INSERT INTO mon_sample(id,device_id,capability,task_id,observed_at) VALUES(gen_random_uuid(),?,'probe',?,?)", d.DeviceID, sample, old)
	exec("INSERT INTO mon_hardware_history(id,device_id,version,task_id,source,observed_at,last_seen_at,parts) VALUES(gen_random_uuid(),?,1,?,'test',?,?,'[]')", d.DeviceID, hardware, old, old)
	exec("INSERT INTO mon_observed_config(id,device_id,version,task_id,source,observed_at,last_seen_at,digest,snapshot) VALUES(gen_random_uuid(),?,1,?,'test',?,?,'fixture','{}')", d.DeviceID, config, old, old)
	exec("INSERT INTO mon_fos_event(id,device_id,task_id,observed_at,fid,sequence,code,severity,message) VALUES(gen_random_uuid(),?,?,?,1,1,'test','warning','test')", d.DeviceID, fos, old)
	incident := uuid.New()
	exec("INSERT INTO mon_incident(id,device_id,resource,code,rule,state,level,first_at,last_at,occurrences,required,pending) VALUES(?,?,'device','test','standard','open','warning',?,?,1,2,0)", incident, d.DeviceID, old, old)
	exec("INSERT INTO mon_incident_history(id,incident_id,subject_id,at,source,evidence,action,note,request_id,level,resource,code,rule) VALUES(gen_random_uuid(),?,?,?,'health',?,'opened','fixture','','warning','device','test','standard')", incident, d.DeviceID, old, alarm)
	run := func(at time.Time, enabled bool) domain.ArchiveRun {
		t.Helper()
		r, err := repo.Maintain(ctx, at, enabled, 30, 100)
		if err != nil {
			t.Fatal("maintain", err)
		}
		return r
	}
	if run(now, false).Moved != 0 {
		t.Fatal("disabled")
	}
	exec("ALTER TABLE mon_task_archive ADD CONSTRAINT reject_fixture CHECK(state!='succeeded')")
	if _, err := repo.Maintain(ctx, now, true, 30, 100); err == nil || f.count(t, "mon_poll_task", "id", plain) != 1 {
		t.Fatal("rollback")
	}
	exec("ALTER TABLE mon_task_archive DROP CONSTRAINT reject_fixture")
	if r := run(now, true); r.Scanned != 7 || r.Moved != 1 {
		t.Fatal("pinned", r)
	}
	if r := run(now, true); r.Scanned != 0 {
		t.Fatal("reprocessed", r)
	}
	if f.count(t, "mon_poll_task", "id", plain) != 0 {
		t.Fatal("hot duplicate")
	}
	remote := repository.NewPollRepository(db)
	rows, err := remote.RemoteTasks(ctx, domain.SatelliteIdentity{NodeID: node, Generation: 2}, plain)
	if err != nil || len(rows) != 1 || rows[0].ResultDigest != digest || rows[0].Fingerprint != "legacy" {
		t.Fatal("archive receipt", err)
	}
	rows, err = remote.RemoteTasks(ctx, domain.SatelliteIdentity{NodeID: node, Generation: 3}, plain)
	if err != nil || len(rows) > 0 {
		t.Fatal("generation scope")
	}
	if db.Exec("INSERT INTO mon_poll_task(id,device_id,endpoint_id,version,capability,fingerprint,state,queued_at,deadline,satellite_id) VALUES(?,?,?,1,'probe','dup','queued',now(),now(),?)", plain, d.DeviceID, d.EndpointID, node).Error == nil {
		t.Fatal("reused archived id")
	}
	view := receivingOK[domain.CollectionOverview](t, f.app, "GET", "/collection/overview?view=tasks&search="+plain.String(), f.token, nil)
	if view.Total != 1 || view.Tasks[0].ID != plain || view.Capacity == nil || view.Capacity.Archived != 1 || len(view.Capacity.Recent) != 1 || view.Capacity.Recent[0].Day != old.Format(time.DateOnly) {
		t.Fatal("archive lookup", view.Total, view.Capacity)
	}
	if r := run(now.Add(27*24*time.Hour), true); r.Removed != 0 {
		t.Fatal("early expiry")
	}
	if r := run(now.Add(28*24*time.Hour), true); r.Removed != 1 {
		t.Fatal("expiry", r)
	}
	if f.count(t, "mon_task_archive", "id", plain) != 0 {
		t.Fatal("expired task")
	}
	for _, id := range []uuid.UUID{sample, alarm, hardware, config, manual, fos, latest} {
		if f.count(t, "mon_poll_task", "id", id) != 1 {
			t.Fatal("lost evidence")
		}
	}

	// A newer observation can release an old hot pointer after its original
	// partition has expired. Its second lifecycle must not recount old rows.
	add(now.Add(29 * 24 * time.Hour))
	if r := run(now.Add(30*24*time.Hour), true); r.Moved != 1 {
		t.Fatal("released anchor", r)
	}
	if r := run(now.Add(32*24*time.Hour), true); r.Removed != 1 {
		t.Fatal("second generation", r)
	}
	var retired int
	if err := db.Raw("SELECT sum(moved) FROM mon_archive_day WHERE removed_at IS NOT NULL").Row().Scan(&retired); err != nil || retired != 2 {
		t.Fatal("retired", retired, err)
	}
}
