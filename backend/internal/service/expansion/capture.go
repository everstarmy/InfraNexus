package expansion

import (
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

const (
	OceanStor = "huawei.oceanstor"
	Redfish   = "h3c.redfish"
)

// Capture is private to a single offline replay. No raw responses or credentials
// are carried into a result. Serial is matched against the target before dispatch.
type Capture struct {
	Serial        string `json:"-"`
	Adapter       string
	Observation   domain.EquipmentObservation
	Parts         []domain.ObservedPart
	Counts        map[string]int
	RelationsAt   time.Time
	History       *HistorySummary
	RawIndicators []RawIndicator `json:"-"`
}

func snapshot(adapter, serial, source string, at time.Time) *Capture {
	c := &Capture{Serial: serial, Adapter: adapter, Counts: map[string]int{}}
	c.Observation = domain.EquipmentObservation{ObservedAt: at, Source: source, Health: "unknown", SystemInfo: map[string]string{}, LogicalConfig: &[]domain.LogicalObject{}, Metrics: &[]domain.ObservedMetricReading{}}
	return c
}
func (c *Capture) part(kind, slot, serial, model, revision string) {
	c.Parts = append(c.Parts, domain.ObservedPart{Kind: kind, Slot: slot, Serial: strings.TrimSpace(serial), Model: strings.TrimSpace(model), Revision: revision})
	c.Counts[kind]++
}
func (c *Capture) object(kind, id string, attrs map[string]string, members ...string) {
	if members == nil {
		members = []string{}
	}
	rows := c.Observation.LogicalConfig
	*rows = append(*rows, domain.LogicalObject{Context: c.Adapter, Kind: kind, Name: id, Attributes: attrs, Members: members})
	c.Counts[kind]++
}
func (c *Capture) metric(key, subject string, v float64) {
	items := c.Observation.Metrics
	*items = append(*items, domain.ObservedMetricReading{Key: key, Subject: subject, Value: v})
}

type archive struct {
	ctx  context.Context
	root fs.FS
	live *liveRead
}

func (a archive) decode(file string, dst any) error {
	if err := a.ctx.Err(); err != nil {
		return err
	}
	f, err := a.root.Open(file)
	if err != nil {
		return ErrCapture
	}
	defer f.Close()
	const max = 16 << 20
	data, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil || len(data) > max || json.Unmarshal(data, dst) != nil {
		return ErrCapture
	}
	return a.ctx.Err()
}
func (a archive) timestamp(file string) (time.Time, error) {
	var meta struct {
		Finished string `json:"finished_at"`
	}
	if err := a.decode(file, &meta); err != nil {
		return time.Time{}, err
	}
	at, err := time.ParseInLocation(time.DateTime, meta.Finished, time.FixedZone("CST", 8*3600))
	if err != nil {
		return time.Time{}, ErrCapture
	}
	return at, nil
}

// Open decodes a complete export before allowing any of its scopes to publish.
func Open(ctx context.Context, root fs.FS, adapter string) (*Capture, error) {
	a := archive{ctx: ctx, root: root}
	var c *Capture
	var err error
	switch adapter {
	case OceanStor:
		c, err = a.dorado()
	case Redfish:
		c, err = a.r4900()
	default:
		return nil, ErrCapture
	}
	if err != nil {
		return nil, err
	}
	if err = ctx.Err(); err != nil {
		return nil, err
	}
	if c == nil || !validID(c.Serial) || !domain.ValidExpansionHardware(c.Adapter, c.Parts) {
		return nil, ErrIdentity
	}
	c.finish()
	return c, nil
}
func (c *Capture) finish() {
	for kind, n := range c.Counts {
		c.Observation.SystemInfo["inventory."+kind] = strconv.Itoa(n)
	}
}

type replay struct {
	id   uuid.UUID
	data *Capture
}

func NewReplayDriver(id uuid.UUID, data *Capture) domain.PollDriver { return &replay{id, data} }
func (r *replay) Supports(d domain.CollectionDevice, cap domain.Capability) bool {
	if r.data == nil || r.data.Observation.ObservedAt.IsZero() || r.data.Observation.LogicalConfig == nil || d.DeviceID != r.id || r.id == uuid.Nil || d.ValidationLevel != "replay" || d.Adapter != r.data.Adapter {
		return false
	}
	if !(d.Adapter == OceanStor && d.Category == "storage" || d.Adapter == Redfish && d.Category == "server") {
		return false
	}
	return cap == domain.Probe || cap == domain.Configuration || cap == domain.Health || cap == domain.Performance && r.data.Observation.Metrics != nil && len(*r.data.Observation.Metrics) > 0
}
func (r *replay) Collect(ctx context.Context, t domain.PollTarget) domain.PollResult {
	if ctx.Err() != nil {
		return domain.PollResult{Failure: domain.PollTimeout}
	}
	cap := t.Policy.Capability
	if !r.Supports(t.Device, cap) {
		return domain.PollResult{Failure: domain.PollUnsupported}
	}
	if !validID(t.Serial) || t.Serial != r.data.Serial {
		return domain.PollResult{Failure: domain.PollIdentity}
	}
	return r.data.result(cap)
}
func (c *Capture) result(cap domain.Capability) domain.PollResult {
	src := c.Observation
	result := domain.PollResult{ObservedAt: src.ObservedAt}
	dst := domain.EquipmentObservation{Source: src.Source, ObservedAt: src.ObservedAt, Firmware: src.Firmware, Health: "unknown"}
	switch cap {
	case domain.Probe:
		return result
	case domain.Configuration:
		dst.SystemInfo = src.SystemInfo
		dst.LogicalConfig = src.LogicalConfig
		result.CompleteConfiguration = true
	case domain.Health:
		dst.Health = src.Health
		dst.Alerts = src.Alerts
		result.CompleteAlerts = src.Alerts != nil
		result.Hardware = &c.Parts
	case domain.Alerts:
		dst.Alerts = src.Alerts
		result.CompleteAlerts = src.Alerts != nil
	case domain.Performance:
		dst.Metrics = src.Metrics
	}
	result.Observation = &dst
	return result
}
