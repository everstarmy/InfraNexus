package repository

import (
	"context"
	"errors"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestFOSCapture(t *testing.T) {
	const file = "GET_rest_running_brocade-interface_fibrechannel_vf-id_110_200.json"
	const endpoint = "/rest/running/brocade-interface/fibrechannel"
	files := fstest.MapFS{
		"device.json":    {Data: []byte(`{"finished_at":"2026-12-15 16:25:05"}`)},
		"raw/" + file:    {Data: []byte(`{"Response":{"fibrechannel":[{"name":"0/1"}]}}`)},
		"schema/" + file: {Data: []byte(`{"fields":{"Response":{"fields":{"fibrechannel":{"type":"array","count":1}}}}}`)},
	}
	r, at, err := OpenFOSCapture(files, time.FixedZone("CST", 8*3600))
	if err != nil || at.UTC().Hour() != 8 {
		t.Fatal("capture timestamp mismatch")
	}
	if _, err = r.ReadFOS(t.Context(), endpoint, 110); err != nil {
		t.Fatal(err)
	}
	for _, id := range []int{-1, 0, 100, 129} {
		if _, err = r.ReadFOS(t.Context(), endpoint, id); err == nil {
			t.Errorf("unexpected FID accepted: %d", id)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err = r.ReadFOS(ctx, endpoint, 110); !errors.Is(err, context.Canceled) {
		t.Fatal("cancellation lost")
	}
	for _, bad := range []string{`{"Response":{"fibrechannel":[]}}`, `{"errors":"PRIVATE"}`, `{"Response":{"fibrechannel":null}}`, `{"Response":`} {
		files["raw/"+file].Data = []byte(bad)
		if _, err = r.ReadFOS(t.Context(), endpoint, 110); err == nil || strings.Contains(err.Error(), "PRIVATE") {
			t.Fatal("malformed response accepted or leaked")
		}
	}
}
