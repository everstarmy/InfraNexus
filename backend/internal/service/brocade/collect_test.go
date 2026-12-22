package brocade

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"infranexus/internal/domain"
)

type sample map[string]string

func (s sample) ReadFOS(ctx context.Context, key string, fid int) (json.RawMessage, error) {
	v, ok := s[strings.TrimPrefix(key, "/rest/running/brocade-")]
	if !ok || fid != 0 {
		return nil, errors.New("unexpected request")
	}
	return json.RawMessage(v), ctx.Err()
}

func TestCollect(t *testing.T) {
	s := sample{
		"chassis/chassis":                         `{"vf-enabled":false,"product-name":"sample","serial-number":"test"}`,
		"fibrechannel-switch/fibrechannel-switch": `[{"name":"switch","vf-id":-1,"firmware-version":"v8.2.3"}]`,
		"interface/fibrechannel":                  `[{"name":"0/3","default-index":17,"operational-status":2}]`,
		"interface/fibrechannel-statistics":       `[{"name":"0/3","in-crc-errors":0}]`,
		"media/media-rdp":                         `[]`,
		"zone/defined-configuration":              `{"cfg":[],"zone":[],"alias":[]}`,
		"zone/effective-configuration":            `{"enabled-zone":[]}`,
		"name-server/fibrechannel-name-server":    `[]`,
		"fabric/fabric-switch":                    `[]`,
		"maps/switch-status-policy-report":        `{"switch-health":"healthy"}`,
		"fru/fan":                                 `[]`, "fru/power-supply": `[]`,
		"logging/error-log": `[{"message-id":"TEST","severity-level":"error","time-stamp":"2026-01-01T00:00:00Z"}]`,
	}
	t.Run("broken zoning does not block other capabilities", func(t *testing.T) {
		key := "zone/defined-configuration"
		original := s[key]
		delete(s, key)
		defer func() { s[key] = original }()
		for _, cap := range []domain.Capability{domain.Configuration, domain.Health, domain.Performance, domain.Alerts, domain.Probe} {
			_, err := collect(t.Context(), s, time.Now(), "test", cap)
			if (err != nil) != (cap == domain.Configuration) {
				t.Fatalf("capability isolation failed for %s", cap)
			}
		}
	})
	at := time.Now()
	res, err := Collect(t.Context(), s, at, "test")
	if err != nil {
		t.Fatal(err)
	}
	obs := res.Observation
	if len(*obs.Metrics) != 2 || (*obs.Metrics)[0].Value != 0 || obs.Alerts != nil || len(res.Events) != 1 {
		t.Fatal("missing rate, zero counter or event history misinterpreted")
	}
	port := (*obs.LogicalConfig)[0]
	if port.FID != nil || port.Attributes["index"] != "" || port.Attributes["default-index"] != "17" {
		t.Fatal("invented runtime index or FID")
	}
	if _, err = Collect(t.Context(), s, at, "other"); err == nil {
		t.Fatal("accepted wrong chassis")
	}
	for _, tc := range []struct{ resource, body string }{
		{"interface/fibrechannel-statistics", `[{"name":"0/4"}]`},
		{"zone/defined-configuration", `{"zone":[]}`},
		{"fibrechannel-switch/fibrechannel-switch", `[]`},
		{"media/media-rdp", `[{"name":"fc/0/4"}]`},
	} {
		t.Run(tc.resource, func(t *testing.T) {
			old := s[tc.resource]
			defer func() { s[tc.resource] = old }()
			s[tc.resource] = tc.body
			if out, err := Collect(t.Context(), s, at, "test"); err == nil || out.Observation.LogicalConfig != nil {
				t.Fatal("published incomplete snapshot")
			}
		})
	}
}
