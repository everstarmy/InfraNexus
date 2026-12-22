package bootstrap

import (
	"os"
	"runtime"
	"runtime/metrics"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

type soakPoint struct {
	Live, Workers, Descriptors, Pool, DBBytes, TaskBytes, Queue int64
}

func measureSoak(t *testing.T, db *gorm.DB, node uuid.UUID, start time.Time, runs, reads, sessions int) soakPoint {
	t.Helper()
	pool, err := db.DB()
	if err != nil {
		t.Fatal("pool unavailable")
	}
	var p soakPoint
	if err = db.Raw(`SELECT pg_database_size(current_database()) AS db_bytes,pg_total_relation_size('mon_poll_task') AS task_bytes,queue_depth AS queue FROM mon_executor WHERE id=?`, node).Row().Scan(&p.DBBytes, &p.TaskBytes, &p.Queue); err != nil {
		t.Fatal("soak storage measurement")
	}
	var fd []os.DirEntry
	for _, dir := range []string{"/proc/self/fd", "/dev/fd"} {
		fd, err = os.ReadDir(dir)
		if err == nil {
			break
		}
	}
	if err != nil {
		t.Fatal("cannot sample descriptors")
	}
	// Observe retained heap after the most recent natural GC without forcing
	// a collection or changing the timing of the workload.
	values := []metrics.Sample{{Name: "/gc/heap/live:bytes"}, {Name: "/gc/cycles/total:gc-cycles"}}
	metrics.Read(values)
	p.Live = int64(values[0].Value.Uint64())
	p.Workers = int64(runtime.NumGoroutine())
	p.Descriptors = int64(len(fd))
	p.Pool = int64(pool.Stats().OpenConnections)
	t.Logf("soak elapsed=%ds tasks=%d reads=%d sessions=%d goroutines=%d live_bytes=%d gc=%d fd=%d pool=%d db_bytes=%d task_bytes=%d queue=%d", int(time.Since(start).Seconds()), runs, reads, sessions, p.Workers, p.Live, values[1].Value.Uint64(), p.Descriptors, p.Pool, p.DBBytes, p.TaskBytes, p.Queue)
	return p
}

func verifySoak(t *testing.T, points []soakPoint) {
	t.Helper()
	if len(points) < 2 {
		return
	}
	first, last := points[0], points[len(points)-1]
	t.Logf("growth samples=%d db_bytes=%d task_bytes=%d", len(points), last.DBBytes-first.DBBytes, last.TaskBytes-first.TaskBytes)
	if len(points) < 16 {
		return
	}
	// Ignore startup and transient connection bursts. Treat differences as
	// investigation thresholds, not proof of a leak.
	delta := func(value func(soakPoint) int64) int64 {
		median := func(window []soakPoint) int64 {
			vals := make([]int64, len(window))
			for i, v := range window {
				vals[i] = value(v)
			}
			slices.Sort(vals)
			return vals[len(vals)/2]
		}
		n := min(30, (len(points)-5)/2)
		return median(points[len(points)-n:]) - median(points[5:5+n])
	}
	heap := delta(func(p soakPoint) int64 { return p.Live })
	workers := delta(func(p soakPoint) int64 { return p.Workers })
	files := delta(func(p soakPoint) int64 { return p.Descriptors })
	pool := delta(func(p soakPoint) int64 { return p.Pool })
	t.Logf("growth median_live_bytes=%d goroutines=%d fd=%d pool=%d", heap, workers, files, pool)
	if heap > 64<<20 || workers > 32 || files > 32 || pool > 8 {
		t.Error("retained resource growth exceeded budget")
	}
}
