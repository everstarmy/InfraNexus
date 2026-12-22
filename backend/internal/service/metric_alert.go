package service

import (
	"fmt"
	"time"

	"infranexus/internal/domain"
)

// A continuing breach can drive reminders on every monitor tick. Recovery
// always uses the source timestamp, never a second read of the same sample.
func storageSignals(at time.Time, m *domain.MetricStorage, r domain.StorageRules, db *domain.TaskCapacity) []domain.PlatformSignal {
	capacity := domain.PlatformSignal{Code: domain.PlatformCapacity, Persistent: true, Level: "warning"}
	backlog := domain.PlatformSignal{Code: domain.PlatformRefresh, Persistent: true, Level: "warning", Delay: time.Duration(r.BacklogMin) * time.Minute}
	cleanup := domain.PlatformSignal{Code: domain.PlatformCleanup, Persistent: true, Level: "warning"}
	compression := domain.PlatformSignal{Code: domain.PlatformCompress, Persistent: true, Level: "warning"}
	sampling := domain.PlatformSignal{Code: domain.PlatformSampling, Persistent: true, Level: "warning"}
	result := func() []domain.PlatformSignal {
		return []domain.PlatformSignal{capacity, backlog, cleanup, compression, sampling}
	}
	silence := time.Duration(r.SilenceMin) * time.Minute
	if m.Unavailable || m.CheckedAt == nil || at.Sub(*m.CheckedAt) > silence {
		sampling.Bad = true
		sampling.Evidence = at
		sampling.Note = "时序维护采样中断，请检查维护进程和数据库连接"
		if m.Unavailable || m.CheckedAt == nil {
			sampling.Delay = silence
		}
		return result()
	}
	if m.CheckedAt.After(at) {
		return nil
	}
	sampling.Evidence = *m.CheckedAt
	sampling.Bad = m.SampleFailed || len(m.Tiers) != 4 || at.Sub(m.Tiers[0].At) > 2*time.Hour
	sampling.Healthy = !sampling.Bad
	sampling.Note = "时序维护和容量采样正常"
	if sampling.Bad {
		sampling.Note = "时序容量采样失败或已过期，请检查统计权限与采样任务"
	}
	backlog.Evidence = *m.CheckedAt
	backlog.Bad = m.Pending > 0 || m.RefreshFailed
	backlog.Healthy = !backlog.Bad
	backlog.Note = fmt.Sprintf("时序聚合待刷新 %d 个五分钟桶", m.Pending)
	if backlog.Bad {
		if m.Oldest != nil {
			backlog.Note += "，最早桶 " + m.Oldest.UTC().Format(time.RFC3339)
		}
		if m.RefreshFailed {
			backlog.Note += "，最近刷新失败"
		}
	}
	if t := m.MaintenanceAt; t != nil && !t.After(at) && at.Sub(*t) <= 2*time.Hour {
		cleanup.Note = "时序清理成功"
		compression.Note = "时序压缩成功"
		switch {
		case !m.MaintenanceFailed:
			cleanup.Healthy, cleanup.Evidence = true, *t
			compression.Healthy, compression.Evidence = true, *t
		case m.FailureStage == domain.MetricCleanup:
			cleanup.Bad, cleanup.Evidence, cleanup.Note = true, *t, "时序清理事务失败，请检查分块权限及锁等待"
		case m.FailureStage == domain.MetricCompression:
			cleanup.Healthy, cleanup.Evidence = true, *t
			compression.Bad, compression.Evidence, compression.Note = true, *t, "清理已提交，时序分块压缩失败，请检查扩展状态及可用空间"
		}
	}
	var used, budget int64
	var daily *int64
	var sample time.Time
	label := "时序指标"
	if r.BudgetMiB > 0 {
		if sampling.Bad {
			return result()
		}
		used, budget, daily, sample = m.Bytes, r.BudgetMiB<<20, m.DailyBytes, m.Tiers[0].At
	} else if db != nil {
		used, budget, daily, sample = db.DatabaseBytes, db.BudgetBytes, db.DailyBytes, db.At
		label = "整库"
	}
	if budget <= 0 || sample.After(at) || at.Sub(sample) > 2*time.Hour {
		return result()
	}
	pct := 100 * float64(used) / float64(budget)
	capacity.Evidence = sample
	capacity.Bad = pct >= float64(r.WarnPct)
	capacity.Healthy = pct <= float64(r.ClearPct)
	capacity.Note = fmt.Sprintf("%s占用 %.1f%%，预算 %d MiB", label, pct, budget>>20)
	if used >= budget {
		capacity.Level = "critical"
	} else if daily != nil && *daily > 0 {
		days := float64(budget-used) / float64(*daily)
		capacity.Note += fmt.Sprintf("，约 %.1f 天达到预算", days)
		if days <= float64(r.Days) {
			capacity.Bad, capacity.Healthy = true, false
		}
	}

	return result()
}
