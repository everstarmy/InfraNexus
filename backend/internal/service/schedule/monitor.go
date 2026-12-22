package schedule

import (
	"runtime"
	"runtime/metrics"
	"sync"
	"time"

	"golang.org/x/sys/unix"
	"infranexus/internal/domain"
)

// Monitor has one writer (the dispatch loop). Readers only see immutable
// snapshots. Keep the peak of the last minute, not a lifetime high-water mark.
type Monitor struct {
	mu              sync.Mutex
	since           time.Time
	skipped, merged int64
	peaks           [60]struct{ sec, ms int64 }
	latest          *domain.NodeRuntime
	cpu             time.Duration
	valid           bool
}

func (m *Monitor) Record(d domain.PollDispatch, now time.Time) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.since.IsZero() {
		m.since = now
	}
	m.skipped += d.Skipped
	m.merged += d.Merged
	sec := now.Unix()
	p := &m.peaks[sec%60]
	if p.sec != sec {
		p.sec = sec
		p.ms = 0
	}
	p.ms = max(p.ms, d.Lag.Milliseconds())
}
func (m *Monitor) Latest() *domain.NodeRuntime {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.latest
}
func (m *Monitor) Sample(now time.Time, free *int64) *domain.NodeRuntime {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.since.IsZero() {
		m.since = now
	}
	samples := []metrics.Sample{{Name: "/memory/classes/heap/objects:bytes"}}
	metrics.Read(samples)
	r := &domain.NodeRuntime{Since: m.since, At: now, Free: free, Skipped: m.skipped, Merged: m.merged, Heap: int64(samples[0].Value.Uint64()), Goroutines: runtime.NumGoroutine()}
	for _, p := range m.peaks {
		if age := now.Unix() - p.sec; age >= 0 && age < 60 {
			r.Lag = max(r.Lag, p.ms)
		}
	}
	var usage unix.Rusage
	ok := unix.Getrusage(unix.RUSAGE_SELF, &usage) == nil
	if ok {
		cpu := time.Duration(usage.Utime.Nano() + usage.Stime.Nano())
		if prev := m.latest; prev != nil && m.valid && cpu >= m.cpu && now.After(prev.At) {
			pct := 100 * float64(cpu-m.cpu) / float64(now.Sub(prev.At))
			r.CPU = &pct
		}
		m.cpu = cpu
	}
	m.valid = ok
	m.latest = r
	return r
}
func (m *Monitor) CenterSample() {
	now := time.Now()
	if prev := m.Latest(); prev != nil && now.Sub(prev.At) < 10*time.Second {
		return
	}
	var fs unix.Statfs_t
	var free *int64
	if unix.Statfs(".", &fs) == nil {
		v := int64(fs.Bavail) * int64(fs.Bsize)
		free = &v
	}
	m.Sample(now, free)
}
