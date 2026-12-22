package bootstrap

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
)

func TestHardwareHistory(t *testing.T) {
	f, d := pollFixture(t)
	repo := repository.NewPollRepository(f.container.DB)
	base := time.Now().UTC().Truncate(time.Second).Add(-time.Hour)
	write := func(i int, parts ...domain.ObservedPart) {
		at := base.Add(time.Minute * time.Duration(i))
		now := time.Now().UTC()
		task := domain.PollRecord{ID: uuid.New(), DeviceID: d.DeviceID, EndpointID: d.EndpointID, Version: d.Version, Capability: domain.Health, QueuedAt: now, StartedAt: &now, Deadline: now.Add(time.Minute)}
		if err := repo.Start(t.Context(), task); err != nil {
			t.Fatal(err)
		}
		task.State = "succeeded"
		if err := repo.End(t.Context(), task, domain.PollResult{Hardware: &parts, ObservedAt: at, Observation: &domain.EquipmentObservation{Source: "fixture", Health: "healthy", ObservedAt: at}}); err != nil {
			t.Fatal(err)
		}
	}
	fan := domain.ObservedPart{Kind: "fan", Slot: "1", Serial: "F"}
	power := domain.ObservedPart{Kind: "power-supply", Slot: "1", Serial: "P"}
	write(1, fan, power)
	write(2, power, fan)
	write(3, fan)
	fan.Slot = "2"
	write(4, power, fan)
	fan.Serial = "R"
	write(6, power, fan)
	fan.Model = "new"
	write(5, fan, power)
	write(7, power, fan)
	path := "/collection/hardware-history/" + d.DeviceID.String()
	read := func(query string) domain.HardwareHistory {
		return receivingOK[domain.HardwareHistory](t, f.app, "GET", path+query, f.token, nil)
	}
	h := read("")
	if len(h.Observations) != 4 || !h.Observations[3].LastSeenAt.Equal(base.Add(2*time.Minute)) || len(read("?at="+base.Add(4*time.Minute).Format(time.RFC3339)).Observations) != 2 {
		t.Fatal("wrong observed timeline", len(h.Observations), len(read("?at="+base.Add(4*time.Minute).Format(time.RFC3339)).Observations))
	}
	if v := read("?version=2").Observations; len(v) != 1 || v[0].Parts.Data()[0].Slot != "2" {
		t.Fatal("wrong hardware version")
	}
	if h.Purchase == "" || h.AcceptedAt == nil || len(h.Allocations) == 0 || len(h.Accepted) == 0 {
		t.Fatal("missing asset history")
	}
	id := uuid.New()
	review := domain.HardwareReview{EvidenceID: h.Observations[0].ID, Note: "现场核实", ActionID: &id}
	reject := func(status int) {
		if got := receivingRequest(t, f.app, "POST", path+"/review", f.token, uuid.NewString(), review); got.Status != status {
			t.Fatal(got.Status)
		}
	}
	reject(409)
	review.ActionID = nil
	receivingOK[bool](t, f.app, "POST", path+"/review", f.token, review)
	reject(409)
	latest := read("")
	if latest.Observations[0].Reviewer == nil || len(latest.Allocations) != len(h.Allocations) {
		t.Fatal("review changed inventory or missing actor")
	}
}
