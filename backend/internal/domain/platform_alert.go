package domain

import (
	"context"
	"time"

	"github.com/google/uuid"
)

const (
	PlatformOffline  = "platform.offline"
	PlatformBacklog  = "platform.backlog"
	PlatformOverload = "platform.overload"
	PlatformRate     = "platform.success_rate"
	PlatformStale    = "platform.stale"
	PlatformDisk     = "platform.disk"
)

func PlatformTitle(code string) string {
	return map[string]string{
		PlatformCapacity: "数据库容量即将耗尽", PlatformRefresh: "时序聚合持续积压", PlatformCompress: "时序压缩失败", PlatformCleanup: "时序清理失败", PlatformSampling: "时序采样中断",
		PlatformOffline: "卫星离线", PlatformBacklog: "持续积压", PlatformOverload: "调度超载",
		PlatformRate: "采集成功率下降", PlatformStale: "采集数据长期未更新", PlatformDisk: "磁盘空间不足",
	}[code]
}

type PlatformRateSample struct {
	NodeID         uuid.UUID
	Total, Success int64
	Latest         time.Time
}
type PlatformSignals struct {
	PolicyRevision int64
	Rules          AlertRules
	NodeID         uuid.UUID
	Generation     int64
	At             time.Time
	Checks         []PlatformSignal
}
type PlatformSignal struct {
	// Persistent faults may advance reminder timers between measurements.
	// Recovery and initial detection still require fresh evidence.
	Persistent          bool
	Code, Level, Note   string
	Evidence            time.Time
	Bad, Healthy, Muted bool
	Delay               time.Duration
	Skipped             int64
	Session             *time.Time
}
type PlatformCheck struct {
	ElapsedSec, ReminderSec, PolicyRevision int64
	Reminders                               int
	ID, NodeID                              uuid.UUID
	Code                                    string
	Evaluated                               time.Time
	Evidence, BadSince, SessionStart        *time.Time
	Skipped                                 int64
}

func (PlatformCheck) TableName() string { return "mon_platform_check" }

type PlatformRepository interface {
	Apply(context.Context, PlatformSignals) error
}
type PlatformMonitor interface {
	Evaluate(context.Context, time.Time) error
	Run(context.Context)
}

// Advance requires distinct observations for recovery. An unavailable
// dependency freezes the episode, never turning missing data into success.
func (c *PlatformCheck) Advance(a *Incident, s PlatformSignal, at time.Time) string {
	if !at.After(c.Evaluated) {
		return ""
	}
	if at.Sub(c.Evaluated) > time.Minute {
		c.BadSince = nil
		a.Pending = 0
	}
	c.Evaluated = at
	if s.Muted {
		c.BadSince = nil
		a.Pending = 0
		if a.ID != uuid.Nil && !a.AutoMuted {
			a.AutoMuted = true
			return "offline_hold"
		}
		return ""
	}
	if s.Evidence.IsZero() {
		c.BadSince = nil
		a.Pending = 0
		return ""
	}
	evidence := s.Evidence.UTC().Truncate(time.Microsecond)
	if c.Evidence != nil && !evidence.After(*c.Evidence) {
		if s.Persistent && s.Bad && evidence.Equal(*c.Evidence) && a.ID != uuid.Nil && a.Pending == 0 && c.BadSince != nil {
			return "repeated"
		}
		return ""
	}
	c.Evidence = &evidence
	if s.Code == PlatformOverload {
		if c.SessionStart != nil && s.Session != nil && s.Session.Truncate(time.Microsecond).Equal(*c.SessionStart) && s.Skipped > c.Skipped {
			s.Bad, s.Healthy = true, false
		}
		c.Skipped, c.SessionStart = s.Skipped, s.Session
	}
	if !s.Bad && !s.Healthy {
		c.BadSince = nil
		a.Pending = 0
		return ""
	}
	if s.Bad {
		if c.BadSince == nil {
			c.BadSince = &at
		}
		if a.ID == uuid.Nil && at.Sub(*c.BadSince) < s.Delay {
			return ""
		}
	} else {
		c.BadSince = nil
		if a.ID == uuid.Nil {
			return ""
		}
	}
	unmute := a.AutoMuted
	action := a.Advance(PassiveOutput{Rule: "platform", Key: s.Code, Resource: "collector", Level: s.Level, Required: 2, Recovery: !s.Bad}, at, time.Time{})
	if action == "verifying" {
		return action
	}
	a.AutoMuted = false
	a.Summary = s.Note
	if unmute && action == "repeated" {
		return "offline_release"
	}
	return action
}
