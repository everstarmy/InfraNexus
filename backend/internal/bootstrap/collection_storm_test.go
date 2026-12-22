package bootstrap

import (
	"os"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"

	"infranexus/internal/domain"
	"infranexus/internal/repository"
)

// Exercise incident ingestion after protocol parsing. Repeated transport IDs
// must not increment occurrences; repeated evidence must not fan out alerts.
func TestCollectionIncidentStorm(t *testing.T) {
	if os.Getenv("INFRANEXUS_C14") != "1" || os.Getenv("INFRANEXUS_REQUIRE_TIMESCALE") != "1" {
		t.Skip("dedicated load run")
	}
	const devices = 40
	const burst = 50
	f := scaleFixture(t, devices)
	db := f.container.DB
	ctx := t.Context()
	if err := MigrateMetrics(db); err != nil {
		t.Fatal(err)
	}
	var ids []uuid.UUID
	if err := db.Table("mon_endpoint_device").Pluck("device_id", &ids).Error; err != nil || len(ids) != devices {
		t.Fatal("devices", len(ids))
	}
	logs := repository.NewPassiveRepository(db)
	node, err := logs.Center(ctx)
	if err != nil {
		t.Fatal(err)
	}
	rev := domain.PassiveRevision{ID: uuid.New(), Version: 1, Protocol: "syslog", Node: node, Actor: uuid.New(), Policy: datatypes.NewJSONType(domain.PassivePolicy{Protocol: "syslog", Node: node, Space: "lab"})}
	if err = logs.Publish(ctx, rev); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	base := start.Add(-5 * time.Second)
	emit := func(recovery bool) {
		var wg sync.WaitGroup
		for worker := range 4 {
			wg.Go(func() {
				for i := worker; i < len(ids); i += 4 {
					n, offset := burst, 0
					if recovery {
						n, offset = 2, burst
					}
					for j := range n {
						at := base.Add(time.Duration(offset+j) * time.Millisecond)
						sample := domain.PassiveSample{Version: "syslog", Kind: "log", Variables: []domain.PassiveVariable{{OID: "timestamp", Value: at.UTC().Format(time.RFC3339Nano)}}}
						event := domain.PassiveOutput{Rule: "burst", Key: "link", Resource: "port-1", Level: "warning", Text: "fixture", Recovery: recovery, Required: 2}
						row := domain.PassiveRecord{ID: uuid.New(), Received: at, Protocol: "syslog", Revision: rev.ID, Node: node, Space: "lab", Source: "192.0.2.1", Device: &ids[i], Status: "matched", Sample: datatypes.NewJSONType(sample), Analysis: datatypes.NewJSONType(domain.PassiveAnalysis{Events: []domain.PassiveOutput{event}})}
						for range 2 {
							if e := logs.Store(ctx, row, row.ID.String(), 0, 0); e != nil {
								t.Errorf("store %T", e)
								return
							}
						}
					}
				}
			})
		}
		wg.Wait()
	}
	check := func(sql string, want int) {
		t.Helper()
		var got int
		if err := db.Raw(sql).Row().Scan(&got); err != nil || got != want {
			t.Fatal(sql, got, want, err)
		}
	}
	emit(false)
	elapsed := time.Since(start)
	check("SELECT count(*) FROM mon_incident WHERE state='open' AND occurrences=50", devices)
	check("SELECT count(*) FROM mon_incident_outbox WHERE event='opened'", devices)
	check("SELECT count(*) FROM mon_passive_receipt WHERE duplicates=1", devices*burst)
	inbox := repository.NewIncidentRepository(db)
	dispatch := func() {
		if err := db.Exec("UPDATE mon_incident_delivery SET next_at=now() WHERE state='pending'").Error; err != nil {
			t.Fatal(err)
		}
		if _, err := inbox.Deliver(ctx); err != nil {
			t.Fatal(err)
		}
	}
	dispatch()
	check("SELECT max(n) FROM (SELECT count(*) n FROM mon_incident_delivery WHERE state='delivered' GROUP BY recipient_id) x", 20)
	emit(true)
	check("SELECT count(*) FROM mon_incident WHERE state='recovered'", devices)
	check("SELECT count(*) FROM mon_incident_outbox", devices*2)
	// Move the completed rate window only; never wait for or call a real channel.
	if err := db.Exec("UPDATE mon_incident_delivery SET finished_at=now()-interval '2 minutes' WHERE state='delivered'").Error; err != nil {
		t.Fatal(err)
	}
	for range 5 {
		dispatch()
	}
	check("SELECT count(*) FROM mon_incident_delivery WHERE state='pending'", 0)
	check(`SELECT count(*) FROM (SELECT recipient_id,incident_id FROM mon_incident_delivery d JOIN mon_incident_outbox o ON d.event_id=o.id WHERE d.state='delivered' GROUP BY recipient_id,incident_id HAVING count(*)<>2) s`, 0)
	check("SELECT count(*) FROM mon_incident_history WHERE rule='burst'", devices*(burst+2))
	var size int64
	if err := db.Raw(`SELECT sum(pg_total_relation_size(relid))::bigint FROM pg_stat_user_tables WHERE schemaname=current_schema() AND relname LIKE 'mon_incident%'`).Row().Scan(&size); err != nil || size == 0 {
		t.Fatal("storage measurement")
	}
	t.Logf("storm attempts=%d evidence=%d incidents=%d transitions=%d per_minute=%d ingest=%v total=%v incident_tables_bytes=%d", devices*(burst+2)*2, devices*(burst+2), devices, devices*2, 20, elapsed, time.Since(start), size)
	if elapsed > 90*time.Second {
		t.Fatalf("storm ingest exceeded budget %v", elapsed)
	}
}
