package domain

import (
	"context"
	"time"

	"github.com/google/uuid"
)

const InboxRouteID = "00000000-0000-4000-8000-000000000012"

type ForwardRoute struct {
	ID       uuid.UUID  `json:"id"`
	Name     string     `json:"name"`
	Kind     string     `json:"kind"`
	Enabled  bool       `json:"enabled"`
	Critical bool       `json:"critical"`
	DeviceID *uuid.UUID `json:"device_id"`
	Rate     int        `json:"rate"`
	Revision string     `json:"-"`
}

type ForwardJob struct {
	Node       string    `json:"-"`
	Actor      uuid.UUID `json:"-"`
	ID         uuid.UUID `json:"id"`
	RouteID    uuid.UUID `json:"route_id"`
	IncidentID uuid.UUID `json:"incident_id"`
	Event      string    `json:"event"`
	State      string    `json:"state"`
	Attempts   int       `json:"attempts"`
	CreatedAt  time.Time `json:"created_at"`
	Level      string    `json:"level"`
	Code       string    `json:"-"`
}

type ForwardPage struct {
	Routes []ForwardRoute `json:"routes"`
	Jobs   []ForwardJob   `json:"jobs"`
}

type ForwardCommand struct {
	Route  uuid.UUID `json:"route"`
	Job    uuid.UUID `json:"job"`
	Action string    `json:"action"`
	Note   string    `json:"note"`
}

type ForwardRepository interface {
	Prune(context.Context) error
	Reconcile(context.Context, []ForwardRoute) error
	Page(context.Context, []ForwardRoute, int) (ForwardPage, error)
	Change(context.Context, ForwardRoute, uuid.UUID, ForwardCommand) error
	Claim(context.Context, ForwardRoute) (ForwardJob, error)
	Finish(context.Context, ForwardJob, string) error
}

type ForwardService interface {
	List(context.Context, int) (ForwardPage, error)
	Act(context.Context, uuid.UUID, ForwardCommand) error
	Run(context.Context)
}
