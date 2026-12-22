package expansion

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/google/uuid"
)

func TestArrayFailover(t *testing.T) {
	a, b := uuid.New(), uuid.New()
	scope := ArrayScope{"array", map[string]uuid.UUID{"a": a, "b": b}}
	for _, order := range [][]string{{"a", "b"}, {"b", "a"}} {
		ids, err := scope.Resolve("array", order)
		if err != nil || len(ids) != 2 || ids[0] != scope.Controllers[order[0]] || ids[1] != scope.Controllers[order[1]] {
			t.Fatal("lost controller scope")
		}
	}
	for _, keys := range [][]string{{"a"}, {"a", "a"}, {"a", "c"}} {
		if _, err := scope.Resolve("array", keys); err != ErrIdentity {
			t.Fatal("accepted ambiguous set")
		}
	}
	if _, err := scope.Resolve("foreign", []string{"a", "b"}); err != ErrIdentity {
		t.Fatal("foreign system")
	}
	scope.Controllers["b"] = a
	if _, err := scope.Resolve("array", []string{"a", "b"}); err != ErrIdentity {
		t.Fatal("duplicate asset")
	}
}

func TestReplaySystem(t *testing.T) {
	const prefix = "GET_redfish_v1_Systems"
	const index = `{"@odata.id":"/redfish/v1/Systems","Members@odata.count":2,"Members":[{"@odata.id":"/redfish/v1/Systems/a"},{"@odata.id":"/redfish/v1/Systems/b"}]}`
	const first = `{"@odata.id":"/redfish/v1/Systems/a","Id":"a","SerialNumber":"first","MemorySummary":{"TotalSystemMemoryGiB":0},"Status":{"Health":"Critical"}}`
	const second = `{"@odata.id":"/redfish/v1/Systems/b","Id":"b","SerialNumber":"second","Status":{"Health":"Future"}}`
	files := fstest.MapFS{prefix + "_200.json": {Data: []byte(index)}, prefix + "_a_200.json": {Data: []byte(first)}, prefix + "_b_200.json": {Data: []byte(second)}}
	at := time.Now()
	obs, err := ReplaySystem(t.Context(), files, "second", at)
	if err != nil || obs.Health != "unknown" || len(obs.SystemInfo) != 0 || obs.Alerts != nil || obs.LogicalConfig != nil {
		t.Fatal("missing data became authoritative")
	}
	obs, err = ReplaySystem(t.Context(), files, "first", at)
	if err != nil || obs.Health != "critical" || obs.SystemInfo["memory_gib"] != "0" {
		t.Fatal("explicit zero lost")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err = ReplaySystem(ctx, files, "first", at); !errors.Is(err, context.Canceled) {
		t.Fatal("cancellation ignored")
	}
	if _, err = ReplaySystem(t.Context(), files, "foreign", at); err != ErrIdentity {
		t.Fatal("wrong system")
	}
	for _, bad := range []string{first, `{"@odata.id":"/redfish/v1/Systems/b","Id":"b","SerialNumber":"first"}`, "{}", ""} {
		files[prefix+"_b_200.json"].Data = []byte(bad)
		if _, err = ReplaySystem(t.Context(), files, "first", at); err == nil {
			t.Fatal("accepted incomplete or duplicate system")
		}
	}
	files[prefix+"_b_200.json"].Data = []byte(second)
	for _, change := range [][2]string{{"Systems/b", "Systems/a"}, {"Systems/b", "Systems/.."}, {"Systems/b", "Systems/b?q=1"}, {"/redfish/v1/Systems/b", "https://example.invalid/b"}, {`count":2`, `count":1`}, {`count":2`, `count":2,"Members@odata.nextLink":"page2"`}} {
		files[prefix+"_200.json"].Data = []byte(strings.Replace(index, change[0], change[1], 1))
		if _, err = ReplaySystem(t.Context(), files, "first", at); err != ErrCapture {
			t.Fatal("invalid collection")
		}
	}
}

func TestRedfishSelftest(t *testing.T) {
	base := os.Getenv("C15_REPLAY_ROOT")
	if base == "" {
		t.Skip("optional external selftest captures")
	}
	for _, fixture := range []string{"mock-redfish", "mock-redfish-session"} {
		t.Run(fixture, func(t *testing.T) {
			root, err := os.OpenRoot(filepath.Join(base, fixture, "raw"))
			if err != nil {
				t.Fatal("missing fixture")
			}
			defer root.Close()
			for i, want := range []string{"healthy", "degraded"} {
				var member system
				if err := read(t.Context(), root.FS(), []string{"_1", "_2"}[i], &member); err != nil {
					t.Fatal(err)
				}
				obs, err := ReplaySystem(t.Context(), root.FS(), member.SerialNumber, time.Now())
				if err != nil || obs.Health != want {
					t.Fatal("unexpected member", i, err)
				}
				for _, key := range []string{"memory_gib", "processor_count"} {
					if _, ok := obs.SystemInfo[key]; ok != (i == 0) {
						t.Fatal("summary presence", key)
					}
				}
			}
		})
	}
}
