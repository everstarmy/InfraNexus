// Command fos-replay validates a spider device directory offline. It never opens
// a network connection or emits switch identities, configuration or log texts.
package main

import (
	"context"
	"flag"
	"log/slog"
	"os"
	"time"

	"infranexus/internal/repository"
	"infranexus/internal/service/brocade"
)

func main() {
	flag.Parse()
	if flag.NArg() == 0 {
		flag.Usage()
		os.Exit(2)
	}
	failed := false
	for i, dir := range flag.Args() {
		if err := replay(dir); err != nil {
			slog.Error("Capture replay failed", "component", "fos-replay", "event", "fos.replay_failed", "input", i+1, "reason", err)
			failed = true
		}
	}
	if failed {
		os.Exit(1)
	}
}

func replay(dir string) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return os.ErrInvalid
	}
	defer root.Close()
	reader, at, err := repository.OpenFOSCapture(root.FS(), time.FixedZone("CST", 8*60*60))
	if err != nil {
		return err
	}
	snapshot, err := brocade.Collect(context.Background(), reader, at, "")
	if err != nil {
		return err
	}
	obs := snapshot.Observation
	counts := map[string]int{}
	for _, obj := range *obs.LogicalConfig {
		counts[obj.Kind]++
	}
	slog.Info("Offline observation decoded", "component", "fos-replay", "event", "fos.replayed", "model", obs.SystemInfo["model"], "firmware", obs.Firmware, "health", obs.Health, "objects", counts, "statistics_ports", snapshot.StatisticsPorts, "history_events", len(snapshot.Events))
	return nil
}
