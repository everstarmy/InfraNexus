package service

import (
	"context"
	"crypto/x509"
	"github.com/google/uuid"
	"infranexus/internal/config"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
	"math"
	"slices"
	"strings"
	"time"
)

type overviewService struct {
	metrics domain.MetricService
	cfg     *config.Config
	runtime func() *domain.NodeRuntime
	repo    domain.CollectionOverviewRepository
	center  bool
}

func NewCollectionOverviewService(repo domain.CollectionOverviewRepository, center bool, runtime func() *domain.NodeRuntime, cfg *config.Config, metrics domain.MetricService) domain.CollectionOverviewService {
	return &overviewService{metrics: metrics, repo: repo, center: center, runtime: runtime, cfg: cfg}
}

func (s *overviewService) Overview(ctx context.Context, q domain.OverviewQuery) (domain.CollectionOverview, error) {
	if q.Size == 0 {
		q.Size = domain.OverviewPageSize
	}
	if q.Page == 0 {
		q.Page = 1
	}
	if q.Minutes == 0 {
		q.Minutes = 60
	}
	if q.View == "" {
		q.View = "devices"
	}
	q.Search = strings.TrimSpace(q.Search)
	invalid := domain.CollectionOverview{}
	if q.Size < 1 || q.Size > 100 || q.Page < 1 || q.Page > 1000000 || len(q.Search) > 128 || strings.ContainsRune(q.Search, 0) || !slices.Contains([]int{15, 60, 360, 1440}, q.Minutes) || q.Capability != "" && !slices.Contains(pollCapabilities[:], q.Capability) {
		return invalid, apperr.ErrParamInvalid
	}
	if q.Device != "" {
		id, err := uuid.Parse(q.Device)
		if err != nil || id == uuid.Nil || q.View != "tasks" {
			return invalid, apperr.ErrParamInvalid
		}
		q.Device = id.String()
	}
	if q.Node != "" && q.Node != "center" {
		id, e := uuid.Parse(q.Node)
		if e != nil || id == uuid.Nil {
			return invalid, apperr.ErrParamInvalid
		}
		q.Node = id.String()
	}
	allowed := []string{"", "abnormal", "disabled", "enabled", "fresh", "stale", "missing", "blocked", "offline", "failed", "healthy"}
	if q.View == "tasks" {
		allowed = []string{"", "errors", "active", "queued", "running", "succeeded", "failed", "expired", "canceled"}
	} else if q.View != "devices" {
		return invalid, apperr.ErrParamInvalid
	}
	if !slices.Contains(allowed, q.Filter) {
		return invalid, apperr.ErrParamInvalid
	}
	at := time.Now().UTC()
	from := at.Add(-time.Duration(q.Minutes) * time.Minute)
	data, err := s.repo.Snapshot(ctx, q, from, at)
	if err != nil {
		return invalid, err
	}
	out := s.summarize(data, q, from, at)
	out.Capacity = forecastCapacity(data, at, s.cfg)
	if s.metrics != nil {
		out.MetricStorage = s.metrics.Storage(ctx, at)
	}
	return out, nil
}

func (s *overviewService) summarize(data domain.OverviewSnapshot, q domain.OverviewQuery, from, at time.Time) domain.CollectionOverview {
	out := domain.CollectionOverview{At: at, From: from, Eligible: len(data.Devices), PageSize: q.Size, States: map[string]int64{}, Tasks: data.Tasks, Total: data.Total, Devices: []domain.OverviewDevice{}, Nodes: []domain.OverviewNode{}, Trend: make([]domain.OverviewBucket, 12)}
	if out.Tasks == nil {
		out.Tasks = []domain.OverviewTask{}
	}
	for i := range out.Trend {
		out.Trend[i].At = from.Add(time.Duration(i) * (at.Sub(from) / 12))
	}
	for _, c := range data.Counts {
		out.States[c.State] += c.N
		if c.Bucket >= 0 && c.Bucket < len(out.Trend) {
			switch c.State {
			case "succeeded":
				out.Trend[c.Bucket].Succeeded += c.N
			case "failed", "expired":
				out.Trend[c.Bucket].Failed += c.N
			}
		}
	}
	out.CenterEnabled = s.center
	if s.runtime != nil {
		out.Center = s.runtime()
	}
	durations := map[string]domain.DurationStats{}
	for _, v := range data.Durations {
		durations[v.Node] = v
	}
	out.Durations = durations["all"]
	out.CenterDurations = durations["center"]
	samples := map[uuid.UUID][]domain.NodeSample{}
	for _, p := range data.Samples {
		samples[p.NodeID] = append(samples[p.NodeID], p)
	}
	nodes := map[uuid.UUID]int{}
	for _, n := range data.Satellites {
		if n.State != "approved" {
			continue
		}
		cert, err := x509.ParseCertificate(n.Certificate)
		online := err == nil && at.Before(cert.NotAfter) && n.LastHeartbeatAt != nil && !at.Before(*n.LastHeartbeatAt) && at.Sub(*n.LastHeartbeatAt) <= 30*time.Second
		nodes[n.NodeID] = len(out.Nodes)
		out.Nodes = append(out.Nodes, domain.OverviewNode{ID: n.NodeID, Name: n.Name, Group: n.GroupName, Online: online, Heartbeat: n.LastHeartbeatAt, Depth: n.QueueDepth, Delta: n.QueueDelta, Since: n.BacklogSince, Durations: durations[n.NodeID.String()]})
		summarizeQueue(&out.Nodes[len(out.Nodes)-1], samples[n.NodeID])
	}
	policy := policies{}
	for _, p := range data.Policies {
		policy[policyKey{p.Scope, p.Capability}] = p
	}
	type deviceCheck struct {
		id  uuid.UUID
		cap domain.Capability
	}
	checks := make(map[deviceCheck]domain.OverviewCheck, len(data.Checks))
	for _, c := range data.Checks {
		checks[deviceCheck{c.DeviceID, c.Capability}] = c
	}
	var rows []domain.OverviewDevice
	if q.View == "devices" {
		rows = make([]domain.OverviewDevice, 0, len(data.Devices))
	}
	for _, d := range data.Devices {
		row := domain.OverviewDevice{ID: d.DeviceID, Asset: d.AssetCode, Model: d.ModelName, Category: d.Category, Node: d.Node, NodeID: d.NodeID, Enabled: d.Enabled, Status: "disabled", Checks: make([]domain.OverviewCheck, 0, len(pollCapabilities))}
		isCenter := d.NodeKind == "center"
		if d.Enabled {
			out.Enabled++
			row.Block = collectionBlock(d)
			offline, failed, missing, stale := false, false, false, false
			if i, ok := nodes[d.NodeID]; ok {
				out.Nodes[i].Devices++
				offline = !out.Nodes[i].Online
			}
			if isCenter && !s.center && row.Block == "" {
				row.Block = "中心未启用管理网"
			}
			for _, cap := range pollCapabilities {
				p := policy.resolve(d, cap)
				if !p.Enabled || !domain.NativeCapability(d, cap) {
					continue
				}
				check := checks[deviceCheck{d.DeviceID, cap}]
				check.Capability = cap
				check.Interval = p.IntervalSeconds
				out.Expected++
				switch {
				case check.Sample == nil:
					check.Freshness = "missing"
					out.Missing++
					missing = true
				case check.Sample.After(at.Add(30*time.Second)) || at.Sub(*check.Sample) > 2*time.Duration(p.IntervalSeconds)*time.Second:
					check.Freshness = "stale"
					out.Stale++
					stale = true
				default:
					check.Freshness = "fresh"
					out.Fresh++
				}
				failed = failed || check.State == "failed" || check.State == "expired"
				row.Checks = append(row.Checks, check)
			}
			if len(row.Checks) == 0 && row.Block == "" {
				row.Block = "无启用的采集能力"
			}
			switch {
			case row.Block != "":
				row.Status = "blocked"
			case offline:
				row.Status = "offline"
			case failed:
				row.Status = "failed"
			case stale:
				row.Status = "stale"
			case missing:
				row.Status = "missing"
			default:
				row.Status = "healthy"
			}
			if row.Status != "healthy" {
				out.Abnormal++
			}
		}
		if q.View != "devices" || q.Node != "" && q.Node != d.NodeID.String() && !(q.Node == "center" && isCenter) || !strings.Contains(strings.ToLower(row.Asset+" "+row.Model+" "+row.Node), strings.ToLower(q.Search)) {
			continue
		}
		match := q.Filter == "" || q.Filter == row.Status || q.Filter == "abnormal" && row.Enabled && row.Status != "healthy" || q.Filter == "enabled" && row.Enabled
		if q.Filter == "fresh" || q.Filter == "missing" || q.Filter == "stale" || q.Filter == "failed" || q.Capability != "" {
			match = slices.ContainsFunc(row.Checks, func(c domain.OverviewCheck) bool {
				if q.Capability != "" && q.Capability != c.Capability {
					return false
				}
				switch q.Filter {
				case "fresh", "missing", "stale":
					return c.Freshness == q.Filter
				case "failed":
					return c.State == "failed" || c.State == "expired"
				}
				return match
			})
		}
		if match {
			rows = append(rows, row)
		}
	}
	if q.View == "devices" {
		order := map[string]int{"failed": 0, "offline": 1, "blocked": 2, "stale": 3, "missing": 4, "disabled": 5, "healthy": 6}
		slices.SortFunc(rows, func(a, b domain.OverviewDevice) int {
			if a.Status != b.Status {
				return order[a.Status] - order[b.Status]
			}
			return strings.Compare(a.Asset, b.Asset)
		})
		out.Total = int64(len(rows))
		start := min(len(rows), (q.Page-1)*out.PageSize)
		out.Devices = rows[start:min(len(rows), start+out.PageSize)]
		if out.Devices == nil {
			out.Devices = []domain.OverviewDevice{}
		}
	}
	return out
}

// Input is ordered, scoped to one identity, generation and boot. A heartbeat
// gap cuts the series. Only the current non-empty backlog can predict drain.
func summarizeQueue(n *domain.OverviewNode, samples []domain.NodeSample) {
	n.Queue = []domain.QueuePoint{}
	if len(samples) == 0 || n.Heartbeat == nil {
		return
	}
	last := samples[len(samples)-1]
	if !last.QueuePoint.At.Equal(*n.Heartbeat) || last.Depth != n.Depth {
		return
	}
	if last.Goroutines > 0 {
		n.Runtime = &last.NodeRuntime
	}
	for _, p := range samples {
		if size := len(n.Queue); size > 0 {
			gap := p.QueuePoint.At.Sub(n.Queue[size-1].At)
			if gap <= 0 || gap > 30*time.Second {
				n.Queue = n.Queue[:0]
			}
		}
		n.Queue = append(n.Queue, p.QueuePoint)
	}
	if !n.Online || len(n.Queue) < 4 {
		return
	}
	series := n.Queue
	if n.Depth > 0 {
		for len(series) > 0 && series[0].Depth == 0 {
			series = series[1:]
		}
		for i := len(series) - 2; i >= 0; i-- {
			if series[i].Depth == 0 {
				series = series[i+1:]
				break
			}
		}
	}
	if len(series) < 4 {
		return
	}
	seconds := series[len(series)-1].At.Sub(series[0].At).Seconds()
	if seconds < 25 {
		return
	}
	rate := float64(n.Depth-series[0].Depth) * 60 / seconds
	n.PerMinute = &rate
	if n.Depth == 0 || rate >= 0 || n.Depth >= series[len(series)-2].Depth {
		return
	}
	estimate := math.Ceil(-60 * float64(n.Depth) / rate)
	if estimate > 0 && estimate < math.MaxInt64 {
		v := int64(estimate)
		n.DrainSeconds = &v
	}
}
