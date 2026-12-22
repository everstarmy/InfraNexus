package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/config"
	"infranexus/internal/core/logger"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/domain"
)

type platformMonitor struct {
	cfg      *config.Config
	overview overviewService
	repo     domain.PlatformRepository
	log      *slog.Logger
}

func NewPlatformMonitor(source domain.CollectionOverviewRepository, repo domain.PlatformRepository, enabled bool, runtime func() *domain.NodeRuntime, log *slog.Logger, metrics domain.MetricService, cfg *config.Config) domain.PlatformMonitor {
	return &platformMonitor{cfg: cfg, overview: overviewService{metrics: metrics, repo: source, runtime: runtime, center: enabled}, repo: repo, log: log}
}
func (m *platformMonitor) Run(ctx context.Context) {
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			run := requestmeta.WithTask(ctx, uuid.NewString(), "")
			if err := m.Evaluate(run, time.Now().UTC()); err != nil && ctx.Err() == nil {
				m.log.ErrorContext(run, "Collector health evaluation failed", append([]any{"component", "collection.monitor", "event", "collection.monitor_failed"}, logger.SafeError(err)...)...)
			}
		}
	}
}

type platformInput struct {
	policy                    domain.AlertPolicy
	node                      domain.OverviewNode
	generation                int64
	approved                  time.Time
	rate                      domain.PlatformRateSample
	expected, stale, affected int
	incomplete                bool
}

func (m *platformMonitor) Evaluate(ctx context.Context, at time.Time) error {
	at = at.UTC().Truncate(time.Microsecond)
	from := at.Add(-15 * time.Minute)
	data, err := m.overview.repo.Snapshot(ctx, domain.OverviewQuery{View: "platform", Minutes: 15, IncludeBudget: m.cfg != nil && m.cfg.Collection.Timescale && m.cfg.Collection.DatabaseBudgetGiB > 0}, from, at)
	if err != nil {
		return err
	}
	summary := m.overview.summarize(data, domain.OverviewQuery{View: "devices", Page: 1, Size: len(data.Devices)}, from, at)
	inputs := map[uuid.UUID]*platformInput{data.CenterID: {node: domain.OverviewNode{ID: data.CenterID, Online: true, Runtime: summary.Center}}}
	registered := make(map[uuid.UUID]domain.SatelliteNode, len(data.Satellites))
	for _, satellite := range data.Satellites {
		if satellite.State == "approved" {
			registered[satellite.NodeID] = satellite
		}
	}
	for _, n := range summary.Nodes {
		// A heartbeat committed during the snapshot belongs to the next tick.
		// Never classify a newer heartbeat as a lost connection.
		if n.Heartbeat != nil && n.Heartbeat.After(at) {
			continue
		}
		satellite := registered[n.ID]
		inputs[n.ID] = &platformInput{node: n, generation: satellite.Generation, approved: satellite.ApprovedAt}
	}
	for _, v := range data.Rates {
		if p := inputs[v.NodeID]; p != nil {
			p.rate = v
		}
	}
	for _, d := range summary.Devices {
		p := inputs[d.NodeID]
		if p == nil || !d.Enabled {
			continue
		}
		if d.Block != "" {
			for _, check := range d.Checks {
				if check.Freshness != "fresh" {
					p.incomplete = true
				}
			}
			continue
		}
		p.expected += len(d.Checks)
		previous := p.stale
		for _, check := range d.Checks {
			if check.Freshness != "fresh" {
				p.stale++
			}
		}
		if previous != p.stale {
			p.affected++
		}
	}
	var storage *domain.MetricStorage
	if m.overview.metrics != nil {
		storage = m.overview.metrics.Storage(ctx, at)
	}
	var failures []error
	for _, p := range inputs {
		p.policy = data.AlertPolicy
		batch := p.signals(at)
		if p.node.ID == data.CenterID && storage != nil {
			batch.Checks = append(batch.Checks, storageSignals(at, storage, data.AlertPolicy.Config.Storage, forecastCapacity(data, at, m.cfg))...)
		}
		if err := m.repo.Apply(ctx, batch); err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			failures = append(failures, err)
		}
	}
	return errors.Join(failures...)
}
func (p platformInput) signals(at time.Time) domain.PlatformSignals {
	n := p.node
	rules := p.policy.Config.Rules(n.Group)
	if p.policy.Revision == 0 {
		rules = domain.DefaultAlertRules()
	}
	batch := domain.PlatformSignals{Rules: rules, PolicyRevision: p.policy.Revision, NodeID: n.ID, Generation: p.generation, At: at}
	add := func(s domain.PlatformSignal) {
		if s.Level == "" {
			s.Level = "warning"
		}
		if !n.Online && s.Code != domain.PlatformOffline {
			s.Muted = true
		}
		batch.Checks = append(batch.Checks, s)
	}
	if p.generation > 0 {
		evidence := at
		last := p.approved
		if n.Heartbeat != nil {
			last = *n.Heartbeat
			if n.Online {
				evidence = last
			}
		}
		note := "卫星心跳正常"
		if !n.Online {
			note = fmt.Sprintf("卫星不可用，距上次心跳或批准已 %d 秒，请核对链路、证书和采集进程", int(at.Sub(last).Seconds()))
		}
		// A fresh heartbeat rejected by the trust check must not extend the grace period.
		invalidHeartbeat := n.Heartbeat != nil && !n.Online && at.Sub(last) <= 30*time.Second
		overdue := at.Sub(last) > time.Duration(rules.Offline)*time.Second
		offline := !n.Online && at.Sub(p.approved) > 30*time.Second && (overdue || invalidHeartbeat)
		add(domain.PlatformSignal{Code: domain.PlatformOffline, Level: "critical", Evidence: evidence, Bad: offline, Healthy: n.Online, Note: note})
		backlog := domain.PlatformSignal{Code: domain.PlatformBacklog}
		if n.Heartbeat != nil {
			backlog.Evidence = *n.Heartbeat
			backlog.Bad = n.Depth > 0 && n.Since != nil && n.Heartbeat.Sub(*n.Since) >= time.Duration(rules.Backlog)*time.Minute
			backlog.Healthy = n.Depth == 0
			backlog.Note = fmt.Sprintf("积压 %d 条，检查上行链路和节点分配", n.Depth)
		}
		add(backlog)
	}
	disk := domain.PlatformSignal{Code: domain.PlatformDisk}
	overload := domain.PlatformSignal{Code: domain.PlatformOverload, Delay: time.Duration(rules.Overload) * time.Second}
	if r := n.Runtime; r != nil && !r.At.After(at) && at.Sub(r.At) <= 45*time.Second {
		if r.Free != nil {
			disk.Evidence = r.At
			disk.Bad = *r.Free < rules.Disk<<20
			disk.Healthy = *r.Free >= rules.DiskClear<<20
			if *r.Free < rules.DiskCritical<<20 {
				disk.Level = "critical"
			}
			disk.Note = fmt.Sprintf("可用磁盘 %d MiB，低于 %d MiB 触发，达到 %d MiB 恢复", *r.Free>>20, rules.Disk, rules.DiskClear)
		}
		overload.Evidence = r.At
		overload.Bad = r.Lag >= int64(rules.Lag)*1000
		overload.Healthy = r.Lag < int64(rules.LagClear)*1000
		overload.Skipped, overload.Session = r.Skipped, &r.Since
		overload.Note = fmt.Sprintf("近一分钟最大调度滞后 %d ms，本次会话累计跳过 %d 次", r.Lag, r.Skipped)
	}
	add(disk)
	add(overload)
	r := p.rate
	rate := domain.PlatformSignal{Code: domain.PlatformRate}
	if r.Total >= rules.MinTasks {
		rate.Evidence = r.Latest
		rate.Bad = r.Success*100 < rules.Rate*r.Total
		rate.Healthy = r.Success*100 >= rules.RateClear*r.Total
		rate.Note = fmt.Sprintf("近 15 分钟自动采集成功 %d / %d，成功率 %.1f%%", r.Success, r.Total, 100*float64(r.Success)/float64(r.Total))
	}
	add(rate)
	add(domain.PlatformSignal{Code: domain.PlatformStale, Evidence: at, Bad: p.stale > 0, Healthy: p.expected > 0 && p.stale == 0 && !p.incomplete, Delay: time.Duration(rules.Stale) * time.Minute, Note: fmt.Sprintf("%d 台设备共 %d 项超过两个周期或尚无样本，应采 %d 项", p.affected, p.stale, p.expected)})
	return batch
}
