package bootstrap

import (
	"github.com/google/uuid"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"testing"
	"time"
)

func TestCollectionOverview(t *testing.T) {
	f, d := pollFixture(t)
	const path = "/collection/overview"
	if r := receivingRequest(t, f.app, "GET", path, f.approver, uuid.NewString(), nil); r.Status != 403 {
		t.Fatal("permission", r.Status)
	}
	for _, q := range []string{"?device=unknown", "?size=101", "?minutes=12", "?node=other", "?view=tasks&filter=blocked", "?page=-3", "?capability=unknown"} {
		if r := receivingRequest(t, f.app, "GET", path+q, f.token, uuid.NewString(), nil); r.Status != 400 {
			t.Fatal("validation", q, r.Status)
		}
	}
	read := func(q string) domain.CollectionOverview {
		return receivingOK[domain.CollectionOverview](t, f.app, "GET", path+q, f.token, nil)
	}
	first := read("")
	if first.Eligible != 1 || first.Enabled != 1 || first.Missing != 5 || first.Abnormal != 1 || len(first.Devices) != 1 || first.Total != 1 {
		t.Fatal("initial", first.Eligible, first.Enabled, first.Missing, first.Total)
	}
	repo := repository.NewPollRepository(f.container.DB)
	for i, state := range []string{"succeeded", "failed"} {
		start := time.Now().UTC().Add(time.Duration(i-5) * time.Second)
		task := domain.PollRecord{ID: uuid.New(), DeviceID: d.DeviceID, EndpointID: d.EndpointID, Version: d.Version, Capability: domain.Probe, QueuedAt: start, StartedAt: &start, Deadline: time.Now().Add(time.Minute)}
		if err := repo.Start(t.Context(), task); err != nil {
			t.Fatal(err)
		}
		duration := []int64{123, 5000}[i]
		task.DurationMS = &duration
		task.State = state
		if state == "failed" {
			task.Reason = "network"
		}
		if err := repo.End(t.Context(), task, domain.PollResult{ObservedAt: start}); err != nil {
			t.Fatal(err)
		}
	}
	got := read("?minutes=15&filter=failed&capability=probe")
	if got.Durations.Count != 2 || got.Durations.P50 != 123 || got.Durations.P95 != 5000 || got.Durations.Fast != 1 || got.Durations.Slow != 1 || got.CenterDurations.Count != 2 {
		t.Fatal("duration stats", got.Durations)
	}
	if got.Total != 1 || got.Fresh != 1 || got.Missing != 4 || got.States["failed"] != 1 || got.States["succeeded"] != 1 || got.Trend[11].Failed != 1 {
		t.Fatal("aggregate", got.Total, got.Fresh, got.Missing, got.States)
	}
	tasks := read("?view=tasks&filter=errors&node=center")
	if tasks.Total != 1 || len(tasks.Tasks) != 1 || tasks.Tasks[0].Reason != "network" || tasks.Tasks[0].DeviceID != d.DeviceID {
		t.Fatal("failed task", tasks.Total)
	}
	if v := read("?view=tasks&page=2&size=1"); len(v.Tasks) != 1 || v.Total != 2 || v.PageSize != 1 {
		t.Fatal("pagination")
	}
	if read("?view=tasks&device="+uuid.NewString()).Total != 0 {
		t.Fatal("task device isolation")
	}
	if read("?view=tasks&search=not-a-device").Total != 0 || read("?view=tasks&page=2").Total != 2 {
		t.Fatal("task filters")
	}
	if err := f.container.DB.Exec("update mon_endpoint set version=version+1 where id=?", d.EndpointID).Error; err != nil {
		t.Fatal(err)
	}
	if v := read(""); v.Fresh != 0 || v.Missing != 5 || v.States["failed"] != 1 {
		t.Fatal("prior version visible")
	}
}
