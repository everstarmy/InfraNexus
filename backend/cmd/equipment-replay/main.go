// Command equipment-replay checks local exports without printing identifiers.
package main

import (
	"context"
	"infranexus/internal/service/expansion"
	"log/slog"
	"os"
)

func main() {
	if len(os.Args) != 3 || !run(os.Args[1], os.Args[2]) {
		slog.Error("Expected a validated adapter and capture directory", "event", "equipment.replay_failed", "component", "equipment-replay")
		os.Exit(1)
	}
}
func run(adapter, dir string) bool {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return false
	}
	defer root.Close()
	c, err := expansion.Open(context.Background(), root.FS(), adapter)
	if err != nil {
		return false
	}
	slog.Info("Offline inventory verified", "component", "equipment-replay", "event", "equipment.replayed", "adapter", c.Adapter, "counts", c.Counts, "readings", len(*c.Observation.Metrics), "history", c.History, "raw_indicators", len(c.RawIndicators))
	return true
}
