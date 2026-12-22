package domain

import (
	"context"
	"time"

	"github.com/google/uuid"
)

type AlertRules struct {
	Offline      int    `json:"offline_sec"`
	Backlog      int    `json:"backlog_min"`
	Lag          int    `json:"lag_sec"`
	LagClear     int    `json:"lag_clear_sec"`
	Overload     int    `json:"overload_sec"`
	MinTasks     int64  `json:"min_tasks"`
	Rate         int64  `json:"rate_pct"`
	RateClear    int64  `json:"rate_clear_pct"`
	Stale        int    `json:"stale_min"`
	Disk         int64  `json:"disk_mib"`
	DiskCritical int64  `json:"disk_critical_mib"`
	DiskClear    int64  `json:"disk_clear_mib"`
	Inbox        string `json:"inbox"`
	External     string `json:"external"`
	Repeat       int    `json:"repeat_min"`
	Limit        int    `json:"repeat_limit"`
	Escalate     int    `json:"escalate_min"`
}

func DefaultAlertRules() AlertRules {
	return AlertRules{Offline: 30, Backlog: 5, Lag: 10, LagClear: 5, Overload: 30, MinTasks: 20, Rate: 90, RateClear: 95, Stale: 5, Disk: 1024, DiskCritical: 512, DiskClear: 2048, Inbox: "warning", External: "warning", Limit: 3}
}

type AlertWindow struct {
	Group string    `json:"group"`
	Name  string    `json:"name"`
	Start time.Time `json:"start"`
	End   time.Time `json:"end"`
}
type AlertConfig struct {
	Storage StorageRules          `json:"storage"`
	Global  AlertRules            `json:"global"`
	Groups  map[string]AlertRules `json:"groups"`
	Windows []AlertWindow         `json:"windows"`
}

func (c AlertConfig) Rules(group string) AlertRules {
	if r, ok := c.Groups[group]; ok {
		return r
	}
	return c.Global
}

type AlertPolicy struct {
	Revision int64       `json:"revision"`
	Config   AlertConfig `json:"config"`
}
type PolicyVersion struct {
	Revision int64     `json:"revision"`
	Actor    uuid.UUID `json:"actor"`
	At       time.Time `json:"at"`
}
type PolicyPage struct {
	AlertPolicy
	Nodes   map[string]int  `json:"nodes"`
	History []PolicyVersion `json:"history"`
}
type AlertPolicyRepository interface {
	Read(context.Context) (PolicyPage, error)
	Publish(context.Context, uuid.UUID, AlertPolicy) error
}
type AlertPolicyService interface {
	Read(context.Context) (PolicyPage, error)
	Publish(context.Context, uuid.UUID, AlertPolicy) error
}

// Schedule counts only verified, unmuted evaluation intervals. Never replay
// missed reminders after downtime, and prefer escalation when both are due.
func (c *PlatformCheck) Schedule(a *Incident, r AlertRules, elapsed time.Duration) string {
	if elapsed <= 0 || elapsed > time.Minute || a.State != "open" || a.Pending != 0 {
		return "repeated"
	}
	c.ElapsedSec += int64(elapsed.Round(time.Second) / time.Second)
	if r.Escalate > 0 && a.Level == "warning" && c.ElapsedSec >= int64(r.Escalate)*60 {
		a.Level = "critical"
		c.ReminderSec = c.ElapsedSec
		return "escalated"
	}
	if r.Repeat > 0 && c.Reminders < r.Limit && c.ElapsedSec-c.ReminderSec >= int64(r.Repeat)*60 {
		c.ReminderSec = c.ElapsedSec
		c.Reminders++
		return "reminder"
	}
	return "repeated"
}
