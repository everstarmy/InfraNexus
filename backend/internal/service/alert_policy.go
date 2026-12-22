package service

import (
	"context"
	"strings"
	"time"

	"github.com/google/uuid"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

type policyService struct{ repo domain.AlertPolicyRepository }

func NewAlertPolicyService(repo domain.AlertPolicyRepository) domain.AlertPolicyService {
	return &policyService{repo}
}

func (s *policyService) Read(ctx context.Context) (domain.PolicyPage, error) { return s.repo.Read(ctx) }

func validRules(r domain.AlertRules) bool {
	level := func(v string) bool { return v == "warning" || v == "critical" }
	return r.Offline >= 30 && r.Offline <= 3600 &&
		r.Backlog >= 1 && r.Backlog <= 1440 &&
		r.LagClear >= 1 && r.LagClear < r.Lag && r.Lag <= 3600 &&
		r.Overload >= 15 && r.Overload <= 3600 &&
		r.MinTasks >= 1 && r.MinTasks <= 1000000 &&
		r.Rate > 0 && r.Rate < r.RateClear && r.RateClear <= 100 &&
		r.Stale >= 1 && r.Stale <= 1440 &&
		r.DiskCritical > 0 && r.DiskCritical < r.Disk && r.Disk < r.DiskClear && r.DiskClear <= 1<<30 &&
		level(r.Inbox) && level(r.External) &&
		r.Repeat >= 0 && r.Repeat <= 1440 && r.Limit >= 1 && r.Limit <= 100 &&
		r.Escalate >= 0 && r.Escalate <= 10080
}

func (s *policyService) Publish(ctx context.Context, actor uuid.UUID, p domain.AlertPolicy) error {
	c := p.Config
	r := c.Storage
	if r.BudgetMiB < 0 || r.BudgetMiB > 1<<40 || r.ClearPct < 1 || r.ClearPct >= r.WarnPct || r.WarnPct > 100 || r.Days < 1 || r.Days > 365 || r.BacklogMin < 1 || r.BacklogMin > 1440 || r.SilenceMin < 2 || r.SilenceMin > 60 {
		return apperr.ErrParamInvalid
	}
	if actor == uuid.Nil || p.Revision < 0 || !validRules(c.Global) || c.Groups == nil || len(c.Groups) > 500 || c.Windows == nil || len(c.Windows) > 500 {
		return apperr.ErrParamInvalid
	}
	for group, r := range c.Groups {
		if strings.TrimSpace(group) == "" || !validRules(r) {
			return apperr.ErrParamInvalid
		}
	}
	for i, w := range c.Windows {
		w.Name = strings.TrimSpace(w.Name)
		if w.Name == "" || len(w.Name) > 240 || strings.ContainsAny(w.Name, "\x00\r\n") || w.Start.Year() < 2000 || w.End.Year() > 2100 || !w.End.After(w.Start) || w.End.Sub(w.Start) > 366*24*time.Hour {
			return apperr.ErrParamInvalid
		}
		w.Start, w.End = w.Start.UTC(), w.End.UTC()
		c.Windows[i] = w
	}
	return s.repo.Publish(ctx, actor, p)
}
