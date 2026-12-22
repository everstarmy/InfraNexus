package service

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/logger"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/domain"
)

type metricService struct {
	repo   domain.MetricRepository
	policy domain.MetricRetention
	log    *slog.Logger
	now    func() time.Time
}

func NewMetricService(repo domain.MetricRepository, policy domain.MetricRetention, log *slog.Logger) (domain.MetricService, error) {
	if policy == (domain.MetricRetention{}) {
		policy = domain.MetricRetention{RawDays: 30, FiveMinuteDays: 90, HourlyDays: 365, DailyDays: 1825, CompressDays: 7}
	}
	if policy.CompressDays < 1 || policy.CompressDays >= policy.RawDays || policy.RawDays >= policy.FiveMinuteDays || policy.FiveMinuteDays >= policy.HourlyDays || policy.HourlyDays >= policy.DailyDays || policy.DailyDays > 36500 {
		return nil, errors.New("invalid metric storage windows")
	}
	return &metricService{repo: repo, policy: policy, log: log.With("component", "collection.metrics"), now: time.Now}, nil
}
func (s *metricService) limits(now time.Time) map[string]time.Time {
	d := now.UTC().Truncate(24 * time.Hour)
	before := func(days int) time.Time {
		if days%365 == 0 {
			return d.AddDate(-days/365, 0, 0)
		}
		return d.AddDate(0, 0, -days)
	}
	return map[string]time.Time{"raw": before(s.policy.RawDays), "5m": before(s.policy.FiveMinuteDays), "1h": before(s.policy.HourlyDays), "1d": before(s.policy.DailyDays)}
}

func (s *metricService) Series(ctx context.Context, q domain.MetricQuery) (domain.MetricSeries, error) {
	out := domain.MetricSeries{Enabled: s.repo != nil, Points: []domain.MetricBucket{}, From: q.From, To: q.To}
	now := s.now().UTC()
	if q.DeviceID == uuid.Nil || strings.TrimSpace(q.Subject) == "" || len(q.Subject) > 256 || !q.From.Before(q.To) || q.To.After(now.Add(time.Minute)) || domain.GaugeSource(q.Key) == "" && !slices.Contains([]string{"online_ports", "port_crc_errors", "port_crc_delta", "port_rx_rate", "fos_in_rate_raw", "fos_rx_power_raw", "fos_tx_power_raw"}, q.Key) {
		return out, apperr.ErrParamInvalid
	}
	tiers := []string{"raw", "5m", "1h", "1d"}
	index := slices.Index(tiers, q.Tier)
	auto := q.Tier == "" || q.Tier == "auto"
	if auto {
		span := q.To.Sub(q.From)
		switch {
		case span <= 24*time.Hour:
			index = 0
		case span <= 7*24*time.Hour:
			index = 1
		case span <= 31*24*time.Hour:
			index = 2
		default:
			index = 3
		}
	} else if index < 0 {
		return out, apperr.ErrParamInvalid
	}
	if s.repo == nil {
		return out, nil
	}
	limits := s.limits(now)
	for ; index < len(tiers); index++ {
		q.Tier = tiers[index]
		if q.From.Before(limits[q.Tier]) {
			if auto {
				continue
			}
			return out, apperr.ErrParamInvalid.WithMessage("查询起点早于该精度的保留范围")
		}
		points, err := s.repo.Read(ctx, q)
		if err != nil {
			return out, err
		}
		if len(points) > 10000 {
			if auto {
				continue
			}
			return out, apperr.ErrParamInvalid.WithMessage("采样点过多，请缩短时间范围或降低精度")
		}
		for j := range points {
			p := &points[j]
			if p.Value == nil || p.Reset {
				p.Gap = true
			}
			if j > 0 {
				prev := points[j-1]
				seconds := max(prev.PeriodSeconds, p.PeriodSeconds)
				if p.Time.Sub(prev.Time) > time.Duration(seconds)*time.Second*3/2 {
					p.Gap = true
				}
			}
		}
		out.Tier = q.Tier
		out.Points = points
		return out, nil
	}
	return out, apperr.ErrParamInvalid.WithMessage("时间范围超出可用精度，请缩短查询范围")
}

func (s *metricService) Run(ctx context.Context) {
	if s.repo == nil {
		return
	}
	var next, sample time.Time
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	for ctx.Err() == nil {
		task := requestmeta.WithTask(ctx, uuid.NewString(), "")
		now := s.now().UTC()
		err := s.repo.Refresh(task)
		report := domain.MetricMaintenance{RefreshFailed: err != nil}
		if err == nil && !now.Before(next) {
			err = s.repo.Retain(task, s.limits(now), now.AddDate(0, 0, -s.policy.CompressDays))
			report.MaintenanceAt = &now
			report.MaintenanceFailed = err != nil
			switch {
			case errors.Is(err, domain.ErrMetricCompression):
				report.FailureStage = domain.MetricCompression
			case errors.Is(err, apperr.ErrResourceConflict):
				report.FailureStage = domain.MetricDeferred
			case err != nil:
				report.FailureStage = domain.MetricCleanup
			}
			if err == nil {
				next = now.Add(time.Hour)
			}
		}
		if err != nil && ctx.Err() == nil {
			s.log.ErrorContext(task, "Metric maintenance deferred", append([]any{"event", "collection.metric_maintenance_failed"}, logger.SafeError(err)...)...)
		}
		if !now.Before(sample) {
			bounded, cancel := context.WithTimeout(task, 30*time.Second)
			sampleErr := s.repo.SampleStorage(bounded, now)
			cancel()
			if sampleErr != nil {
				report.SampleFailed = true
				if ctx.Err() == nil {
					s.log.ErrorContext(task, "Metric storage sampling failed", append([]any{"event", "collection.metric_sample_failed"}, logger.SafeError(sampleErr)...)...)
				}
			} else {
				sample = now.Truncate(time.Hour).Add(time.Hour)
			}
		}
		checked := s.now().UTC()
		report.CheckedAt = &checked
		if e := s.repo.RecordMaintenance(task, report); e != nil && ctx.Err() == nil {
			s.log.ErrorContext(task, "Metric maintenance status unavailable", append([]any{"event", "collection.metric_status_failed"}, logger.SafeError(e)...)...)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
