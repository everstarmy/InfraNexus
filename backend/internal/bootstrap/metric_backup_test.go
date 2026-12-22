package bootstrap

import (
	"os"
	"os/exec"
	"regexp"
	"strings"
	"testing"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// Optional destructive-environment test only for a disposable, single-test
// Docker database. The dump and the new database stay inside that container.
func verifyMetricBackup(t *testing.T, db *gorm.DB, prefix string) {
	if prefix != "mon_fos_" && prefix != "mon_gauge_" {
		t.Fatal("invalid metric group")
	}
	t.Helper()
	container := os.Getenv("INFRANEXUS_METRIC_BACKUP_CONTAINER")
	if container == "" {
		return
	}
	if !regexp.MustCompile(`^infranexus-metrics-[a-z0-9-]+$`).MatchString(container) {
		t.Fatal("expected isolated metrics container")
	}
	var schema string
	if err := db.Raw("SELECT current_schema()").Scan(&schema).Error; err != nil || !regexp.MustCompile(`^infranexus_test_[a-z0-9]+$`).MatchString(schema) {
		t.Fatal("expected test schema")
	}
	run := func(command string, args ...string) string {
		t.Helper()
		base := []string{"exec", container, command}
		cmd := exec.CommandContext(t.Context(), "docker", append(base, args...)...)
		data, err := cmd.Output()
		if err != nil {
			if exit, ok := err.(*exec.ExitError); ok {
				for _, line := range strings.Split(string(exit.Stderr), "\n") {
					if strings.Contains(line, "ERROR:") || strings.Contains(line, "error:") {
						t.Log(strings.Split(line, "DETAIL:")[0])
						break
					}
				}
			}
			t.Fatalf("backup verification failed at %s", command)
		}
		return strings.TrimSpace(string(data))
	}
	target := "restore_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	path := "/tmp/" + target + ".dump"
	sql := func(name, q string) string {
		return run("psql", "-U", "postgres", "-XAt", "-v", "ON_ERROR_STOP=1", "-d", name, "-c", q)
	}
	if sql("postgres", "SELECT to_regclass('"+schema+"."+prefix+"metric') IS NOT NULL") != "t" {
		t.Fatal("container does not own this fixture")
	}
	run("pg_dump", "-U", "postgres", "-Fc", "--file", path, "postgres")
	run("createdb", "-U", "postgres", target)
	sql(target, "CREATE EXTENSION IF NOT EXISTS timescaledb")
	sql(target, "SELECT timescaledb_pre_restore()")
	run("pg_restore", "-U", "postgres", "--exit-on-error", "-d", target, path)
	sql(target, "SELECT timescaledb_post_restore()")
	for _, name := range []string{prefix + "metric", prefix + "5m", prefix + "1h", prefix + "1d"} {
		query := "SELECT count(*),md5(string_agg(to_jsonb(p)::text,',' ORDER BY to_jsonb(p)::text)) FROM " + schema + "." + name + " p"
		original := sql("postgres", query)
		if strings.HasPrefix(original, "0|") || sql(target, query) != original {
			t.Fatalf("restore mismatch for %s", name)
		}
	}
	t.Log("restored compressed raw data and all three aggregate tiers")
}
