package bootstrap

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service"
)

// The first five capabilities run against unchanged captures. The subsequent
// health samples add synthetic list evidence, never an inferred FOS alarm.
type acceptanceDriver struct {
	domain.PollDriver
	stage atomic.Int32
}

func (a *acceptanceDriver) Collect(ctx context.Context, p domain.PollTarget) domain.PollResult {
	r := a.PollDriver.Collect(ctx, p)
	if stage := a.stage.Load(); stage != 0 && p.Policy.Capability == domain.Health && r.Observation != nil {
		r.ObservedAt = time.Now().UTC()
		r.Observation.ObservedAt = r.ObservedAt
		alerts := []domain.EquipmentAlert{}
		if stage == 1 {
			alerts = append(alerts, domain.EquipmentAlert{Subject: "fixture-port", Code: "fixture-link", Level: "critical", Message: "synthetic link fault"})
		}
		r.Observation.Alerts = &alerts
		r.CompleteAlerts = stage != 2
	}
	return r
}
func checkAcceptance(t *testing.T, f mountFixture, d domain.CollectionDevice, a *acceptanceDriver) {
	t.Helper()
	db := f.container.DB
	worker := service.NewIncidentService(repository.NewIncidentRepository(db), service.NewNotificationService(repository.NewNotificationRepository(db)), f.container.Logger)
	var instance uuid.UUID
	for index, want := range []string{"open", "open", "recovered"} {
		a.stage.Store(int32(index + 1))
		task := waitPoll(t, f, requestCapability(t, f, d, domain.Health).ID)
		if task.State != "succeeded" {
			t.Fatal("acceptance sample", task.State, task.Reason)
		}
		if err := worker.Dispatch(t.Context()); err != nil {
			t.Fatal(err)
		}
		var rows []domain.Incident
		if err := db.Where("device_id=? AND code='fixture-link'", d.DeviceID).Find(&rows).Error; err != nil || len(rows) != 1 || rows[0].State != want {
			t.Fatal("unexpected incident", want, err)
		}
		if index == 0 {
			instance = rows[0].ID
		}
		if instance != rows[0].ID {
			t.Fatal("incident split")
		}
		var events []string
		if err := db.Table("sys_notification").Distinct("event_type").Where("resource_id=?", instance).Order("event_type").Pluck("event_type", &events).Error; err != nil || len(events) != 1+index/2 || events[0] != "incident.opened" || index == 2 && events[1] != "incident.recovered" {
			t.Fatal("notification transition", events, err)
		}
	}
}
