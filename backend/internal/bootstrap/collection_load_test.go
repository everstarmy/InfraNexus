package bootstrap

import (
	"fmt"
	"os"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
)

// One Q08 upper-bound object sweep, without pretending that a FOS port
// exposes ten independent fields. The caller must provision a disposable DB.
func TestCollectionLoad(t *testing.T) { runFOSSweeps(t, 1) }

// Consecutive points exercise predecessor lookups and delta repair on a
// populated chunk. A sweep has its own latency budget, even if others pass.
func TestCollectionSustainedLoad(t *testing.T) { runFOSSweeps(t, 3) }

func runFOSSweeps(t *testing.T, rounds int) {
	if os.Getenv("INFRANEXUS_C14") != "1" || os.Getenv("INFRANEXUS_REQUIRE_TIMESCALE") != "1" {
		t.Skip("dedicated TimescaleDB load run only")
	}
	const devices, ports, workers = 5000, 100, 4
	app, _, closeApp := setupTestApp(t)
	defer closeApp()
	db := app.DB
	if err := MigrateMetrics(db); err != nil {
		t.Fatal(err)
	}
	repo := repository.NewMetricRepository(db)
	ctx := t.Context()
	base := time.Now().UTC().Truncate(time.Hour).Add(-time.Hour)
	readings := make([]domain.ObservedMetricReading, 0, ports*4)
	for i := range ports {
		for _, k := range []string{"port_rx_rate", "port_crc_errors", "fos_rx_power_raw", "fos_tx_power_raw"} {
			readings = append(readings, domain.ObservedMetricReading{Key: k, Subject: fmt.Sprintf("0/%d", i), Value: float64(i)})
		}
	}
	ids := make([]uuid.UUID, devices)
	for i := range ids {
		ids[i] = uuid.New()
	}
	write := func(i int, at time.Time) error {
		return repo.WriteFOS(ctx, domain.PollRecord{DeviceID: ids[i], ID: uuid.New(), Capability: domain.Performance}, domain.EquipmentObservation{ObservedAt: at, Metrics: &readings})
	}
	// Prime the chunk and a known series for concurrent reads.
	if err := write(0, base); err != nil {
		t.Fatal(err)
	}
	stop := make(chan struct{})
	times := make([]time.Duration, devices)
	var reads []time.Duration
	done := make(chan struct{})
	go func() {
		defer close(done)
		tick := time.NewTicker(50 * time.Millisecond)
		defer tick.Stop()
		for {
			select {
			case <-stop:
				return
			case <-tick.C:
				start := time.Now()
				rows, err := repo.FOSRange(ctx, ids[0], "0/1", base, base.Add(time.Minute))
				if err != nil || len(rows) != 1 {
					t.Errorf("concurrent query failed %v", err)
					return
				}
				reads = append(reads, time.Since(start))
			}
		}
	}()
	var totalElapsed time.Duration
	for round := range rounds {
		at := base.Add(time.Duration(round) * time.Minute)
		var writes sync.WaitGroup
		start := time.Now()
		for w := range workers {
			writes.Go(func() {
				for i := w; i < devices; i += workers {
					before := time.Now()
					if err := write(i, at); err != nil {
						t.Errorf("metric batch %d failed %v", i, err)
						return
					}
					times[i] = time.Since(before)
				}
			})
		}
		writes.Wait()
		elapsed := time.Since(start)
		totalElapsed += elapsed
		slices.Sort(times)
		t.Logf("C14 round=%d sweep=%v rows/s=%.0f points/s=%.0f batch_p95=%v", round+1, elapsed, devices*ports/elapsed.Seconds(), devices*ports*4/elapsed.Seconds(), times[len(times)*95/100])
		if elapsed > time.Minute || times[len(times)*95/100] > time.Second {
			t.Error("sweep exceeded local budget")
		}
		if t.Failed() {
			break
		}
	}
	close(stop)
	<-done
	if t.Failed() || len(reads) == 0 {
		t.Fatal("incomplete load run")
	}
	slices.Sort(reads)
	t.Logf("C14 total=%v reads=%d read_p95=%v", totalElapsed, len(reads), reads[len(reads)*95/100])
	if reads[len(reads)*95/100] > time.Second {
		t.Error("read budget exceeded")
	}
	start := time.Now()
	for i := 0; i < devices; i += 20 {
		for _, at := range []time.Time{base.Add(-time.Minute), base} {
			if err := write(i, at); err != nil {
				t.Fatal(err)
			}
		}
	}
	drain := time.Since(start)
	var total, points, deltas int64
	if err := db.Raw("SELECT count(*),count(rx_mbps)+count(crc_errors)+count(rx_power_raw)+count(tx_power_raw),count(crc_delta) FROM mon_fos_metric").Row().Scan(&total, &points, &deltas); err != nil {
		t.Fatal(err)
	}
	t.Logf("C14 backfill=%s rows=%d points=%d repaired=%d", drain, total, points, deltas)
	want := int64(devices*ports*rounds + devices/20*ports)
	if total != want || points != 4*want || deltas != want-devices*ports || drain > 45*time.Second {
		t.Fatal("late, duplicate or continuity budget failed")
	}
}

// Six synthetic minutes at the initial site's port count, with overlapping
// Syslog persistence. Roll up closed UTC buckets, then reconcile row counts.
func TestCollectionMixedLoad(t *testing.T) {
	if os.Getenv("INFRANEXUS_C14") != "1" || os.Getenv("INFRANEXUS_REQUIRE_TIMESCALE") != "1" {
		t.Skip("dedicated TimescaleDB load run only")
	}
	app, _, closeApp := setupTestApp(t)
	defer closeApp()
	db, ctx := app.DB, t.Context()
	if err := MigrateMetrics(db); err != nil {
		t.Fatal(err)
	}
	metrics, logs := repository.NewMetricRepository(db), repository.NewPassiveRepository(db)
	node, err := logs.Center(ctx)
	if err != nil {
		t.Fatal(err)
	}
	rev := domain.PassiveRevision{ID: uuid.New(), Version: 1, Protocol: "syslog", Node: node, Actor: uuid.New(), Policy: datatypes.NewJSONType(domain.PassivePolicy{Protocol: "syslog", Node: node, Space: "lab"})}
	if err = logs.Publish(ctx, rev); err != nil {
		t.Fatal(err)
	}
	var ids [80]uuid.UUID
	for i := range ids {
		ids[i] = uuid.New()
	}
	base := time.Now().UTC().Truncate(24 * time.Hour).Add(-24 * time.Hour)
	var wg sync.WaitGroup
	start := time.Now()
	wg.Go(func() {
		for i := range 1000 {
			row := domain.PassiveRecord{ID: uuid.New(), Received: base.Add(time.Duration(i) * time.Millisecond), Protocol: "syslog", Revision: rev.ID, Node: node, Space: "lab", Source: "192.0.2.1", Device: &ids[i%80], Status: "matched", Sample: datatypes.NewJSONType(domain.PassiveSample{Version: "syslog", Kind: "log"}), Analysis: datatypes.NewJSONType(domain.PassiveAnalysis{Events: []domain.PassiveOutput{{Key: "fixture", Level: "info", Text: "fixture"}}})}
			copies := 1
			if i%10 == 0 {
				copies++
			}
			for range copies {
				if err := logs.Store(ctx, row, row.ID.String(), 0, 0); err != nil {
					t.Error(err)
					return
				}
			}
		}
	})
	for n := range 3 {
		wg.Go(func() {
			for i := n; i < len(ids); i += 3 {
				for minute := range 6 {
					var readings []domain.ObservedMetricReading
					for port := range 62 + i%2 {
						for _, k := range []string{"port_rx_rate", "port_crc_errors", "fos_rx_power_raw", "fos_tx_power_raw"} {
							readings = append(readings, domain.ObservedMetricReading{Key: k, Subject: fmt.Sprintf("0/%d", port), Value: float64(minute)})
						}
					}
					if err := metrics.WriteFOS(ctx, domain.PollRecord{DeviceID: ids[i], ID: uuid.New(), Capability: domain.Performance}, domain.EquipmentObservation{ObservedAt: base.Add(time.Duration(minute) * time.Minute), Metrics: &readings}); err != nil {
						t.Error(err)
						return
					}
				}
			}
		})
	}
	wg.Wait()
	if t.Failed() {
		return
	}
	elapsed := time.Since(start)
	refresh := time.Now()
	if err = metrics.Refresh(ctx); err != nil {
		t.Fatal(err)
	}
	t.Logf("C14 mixed=%s refresh=%s", elapsed, time.Since(refresh))
	if elapsed > 60*time.Second || time.Since(refresh) > 60*time.Second {
		t.Error("mixed load budget exceeded")
	}
	for table, want := range map[string]int64{"mon_passive_record": 1000, "mon_passive_event": 1000, "mon_fos_metric": 30000, "mon_fos_5m": 10000, "mon_fos_1h": 5000, "mon_fos_1d": 5000, "mon_metric_pending": 0} {
		var count int64
		if err = db.Table(table).Count(&count).Error; err != nil || count != want {
			t.Fatalf("%s got %d want %d err %v", table, count, want, err)
		}
	}
}
