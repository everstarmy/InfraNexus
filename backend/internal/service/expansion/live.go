package expansion

import (
	"context"
	"errors"
	"net/url"
	"time"

	"infranexus/internal/domain"
)

// A single authenticated, deadline-bound session. Paths are selected here,
// never from a supplied URL or a captured filename.
type liveRead struct {
	get    func(string, any) error
	serial string
	at     time.Time
	cap    domain.Capability
}

func CollectHTTPS(ctx context.Context, t domain.PollTarget, get func(string, any) error) domain.PollResult {
	a := archive{ctx: ctx, live: &liveRead{get: get, serial: t.Serial, at: time.Now().UTC(), cap: t.Policy.Capability}}
	var c *Capture
	var err error
	switch t.Device.Adapter {
	case Redfish:
		c, err = a.r4900()
	case OceanStor:
		if !memberID.MatchString(t.Serial) || t.Serial == "." || t.Serial == ".." {
			return domain.PollResult{Failure: domain.PollIdentity}
		}
		c, err = (ocean{a, ""}).inventory(t.Serial, a.live.at)
	default:
		return domain.PollResult{Failure: domain.PollUnsupported}
	}
	if ctx.Err() != nil {
		return domain.PollResult{Failure: domain.PollTimeout}
	}
	if errors.Is(err, ErrIdentity) {
		return domain.PollResult{Failure: domain.PollIdentity}
	}
	if err != nil || c == nil || c.Serial != t.Serial {
		return domain.PollResult{Failure: domain.PollParse}
	}
	switch t.Policy.Capability {
	case domain.Health, domain.Configuration:
		if !domain.ValidExpansionHardware(c.Adapter, c.Parts) {
			return domain.PollResult{Failure: domain.PollParse}
		}
	case domain.Performance:
		if !domain.ValidGaugeSample(c.Observation) {
			return domain.PollResult{Failure: domain.PollParse}
		}
	}
	if t.Policy.Capability == domain.Configuration {
		c.finish()
	}
	return c.result(t.Policy.Capability)
}

func (o ocean) online(key string, dst any) error {
	switch key {
	case "system":
		key = "system/"
	case "alarm_currentalarm":
		key = "alarm/currentalarm"
	case "alarm_currentalarm_count":
		key = "alarm/currentalarm/count"
	case "mappingview_range_0-100":
		key = "mappingview?range=" + url.QueryEscape("[0-100]")
	}
	return o.response(key, dst)
}
func (o ocean) association(kind, code, id string, dst any) error {
	q := url.Values{"ASSOCIATEOBJTYPE": {code}, "ASSOCIATEOBJID": {id}, "range": {"[0-10000]"}}
	return o.response(kind+"/associate?"+q.Encode(), dst)
}
