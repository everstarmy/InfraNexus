package bootstrap

import (
	"strconv"
	"testing"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
)

func TestObservedConfigurationHistory(t *testing.T) {
	f, d := pollFixture(t)
	repo := repository.NewPollRepository(f.container.DB)
	base := time.Now().UTC().Truncate(time.Second).Add(-time.Hour)
	write := func(minute int, name string, complete bool, members ...string) {
		started := time.Now().UTC()
		at := base.Add(time.Duration(minute) * time.Minute)
		task := domain.PollRecord{ID: uuid.New(), DeviceID: d.DeviceID, EndpointID: d.EndpointID, Version: d.Version, Capability: domain.Configuration, QueuedAt: started, StartedAt: &started, Deadline: started.Add(time.Minute)}
		if err := repo.Start(t.Context(), task); err != nil {
			t.Fatal(err)
		}
		task.State = "succeeded"
		objects := []domain.LogicalObject{{Kind: "zone", Name: name, Members: members, Attributes: map[string]string{"operational-status": at.String()}}, {Kind: "endpoint", Name: at.String()}}
		if err := repo.End(t.Context(), task, domain.PollResult{ObservedAt: at, CompleteConfiguration: complete, Observation: &domain.EquipmentObservation{Firmware: "9.1", Health: "unknown", Source: "fixture", ObservedAt: at, LogicalConfig: &objects}}); err != nil {
			t.Fatal(err)
		}
	}
	write(0, "A", true, "z", "a")
	write(1, "A", true, "a", "z")
	write(2, "B", true, "z")
	write(4, "A", true, "z", "a")
	write(3, "late", true)
	write(5, "partial", false)
	read := func(s string) []domain.ConfigRevision {
		return receivingOK[[]domain.ConfigRevision](t, f.app, "GET", "/collection/config-history/"+d.DeviceID.String()+s, f.token, nil)
	}
	a := read("")
	if len(a) != 3 || a[0].Snapshot != nil || a[0].Version != 3 || a[0].PreviousID == nil || *a[0].PreviousID != a[1].ID || !a[2].LastSeenAt.Equal(base.Add(time.Minute)) || len(read("?before=3")) != 2 || len(read("?at="+base.Format(time.RFC3339))) != 1 {
		t.Fatal("unexpected revision chain", len(a))
	}
	for i, name := range []string{"A", "B", "A"} {
		rows := read("?version=" + strconv.Itoa(i+1))
		if len(rows) != 1 || rows[0].Snapshot == nil {
			t.Fatal("missing snapshot")
		}
		objects := rows[0].Snapshot.Data().Objects
		if len(objects) != 1 || objects[0].Name != name || len(objects[0].Attributes) != 0 {
			t.Fatal("incorrect normalization")
		}
	}
	if f.count(t, "mon_fos_event", "device_id", d.DeviceID) != 0 {
		t.Fatal("unexpected event")
	}
}
