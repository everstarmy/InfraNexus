package domain

import (
	"context"
	"time"

	"github.com/google/uuid"
)

type Incident struct {
	CalendarMuted bool       `gorm:"->" json:"calendar_muted"`
	Title         string     `gorm:"-" json:"title,omitempty"`
	NodeID        *uuid.UUID `json:"node_id,omitempty"`
	AutoMuted     bool       `json:"auto_muted"`
	Summary       string     `json:"summary,omitempty"`
	ID            uuid.UUID  `json:"id"`
	DeviceID      uuid.UUID  `json:"device_id,omitzero"`
	AssetCode     string     `gorm:"->" json:"asset_code"`
	Resource      string     `json:"resource"`
	Code          string     `json:"code"`
	Rule          string     `json:"rule"`
	State         string     `json:"state"`
	Level         string     `json:"level"`
	FirstAt       time.Time  `json:"first_at"`
	LastAt        time.Time  `json:"last_at"`
	EndedAt       *time.Time `json:"ended_at"`
	Occurrences   int64      `json:"occurrences"`
	Pending       int        `json:"pending"`
	Required      int        `json:"required"`
	ExpiresAt     *time.Time `json:"expires_at"`
	RepairID      *uuid.UUID `json:"repair_id"`
	Suppressed    bool       `gorm:"->" json:"suppressed"`
}

func (a Incident) SubjectID() uuid.UUID {
	if a.NodeID != nil {
		return *a.NodeID
	}
	return a.DeviceID
}
func (Incident) TableName() string { return "mon_incident" }

type IncidentStep struct {
	ID       uuid.UUID  `json:"id"`
	Recorded time.Time  `json:"recorded"`
	At       time.Time  `json:"at"`
	Source   string     `json:"source"`
	Evidence uuid.UUID  `json:"evidence"`
	Action   string     `json:"action"`
	Note     string     `json:"note"`
	Actor    *uuid.UUID `json:"actor"`
	Level    string     `json:"level"`
}

type IncidentHold struct {
	ID      uuid.UUID  `json:"id"`
	Reason  string     `json:"reason"`
	Note    string     `json:"note"`
	Starts  time.Time  `json:"starts"`
	UntilAt time.Time  `json:"until_at"`
	Parent  *uuid.UUID `json:"parent"`
}

type IncidentAction struct {
	Action    string    `json:"action"`
	Note      string    `json:"note"`
	Reference uuid.UUID `json:"reference"`
	Starts    time.Time `json:"starts"`
	Until     time.Time `json:"until"`
}

type IncidentQuery struct {
	Scope      string
	Device, ID uuid.UUID
	History    bool
	Offset     int
}

type PlatformTotals struct {
	Active   int64 `json:"active"`
	Critical int64 `json:"critical"`
	Muted    int64 `json:"muted"`
}
type IncidentPage struct {
	Platform *PlatformTotals `json:"platform,omitempty"`
	Items    []Incident      `json:"items"`
	Steps    []IncidentStep  `json:"steps"`
	Holds    []IncidentHold  `json:"holds"`
	More     bool            `json:"more"`
}

type IncidentOperations interface {
	Query(context.Context, IncidentQuery) (IncidentPage, error)
	Act(context.Context, uuid.UUID, uuid.UUID, IncidentAction) error
}

type IncidentRepository interface {
	IncidentOperations
	Sweep(context.Context) error
	Deliver(context.Context) ([]Notification, error)
}

type IncidentService interface {
	IncidentOperations
	Run(context.Context)
	Dispatch(context.Context) error
}

// Advance runs under the device lock. The watermark survives a closed episode.
func (a *Incident) Advance(e PassiveOutput, at, watermark time.Time) string {
	if !at.After(watermark) {
		return "late"
	}
	if e.Recovery {
		if a.ID == uuid.Nil || a.EndedAt != nil {
			return "clear"
		}
		a.Pending++
		if a.Pending < a.Required {
			return "verifying"
		}
		a.State = "recovered"
		a.EndedAt = &at
		a.ExpiresAt = nil
		return "recovered"
	}
	if a.ID == uuid.Nil || a.EndedAt != nil {
		*a = Incident{ID: uuid.New(), DeviceID: a.DeviceID, NodeID: a.NodeID, Code: e.Key, Resource: e.Resource, Rule: e.Rule, FirstAt: at, State: "open", Level: e.Level, Required: max(1, e.Required)}
	}
	a.Pending = 0
	a.LastAt = at
	a.Occurrences++
	a.ExpiresAt = nil
	if e.TransientSeconds > 0 {
		expiry := at.Add(time.Duration(e.TransientSeconds) * time.Second)
		a.ExpiresAt = &expiry
	}
	if a.Occurrences == 1 {
		return "opened"
	}
	if a.Level != "critical" && e.Level == "critical" {
		a.Level = "critical"
		return "escalated"
	}
	return "repeated"
}
