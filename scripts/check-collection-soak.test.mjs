import { test } from "node:test";
import assert from "node:assert/strict";
import { inspectSoak } from "./check-collection-soak.mjs";

const fixture = [
  "start=2026-12-21T08:00:00Z",
  ...Array.from(
    { length: 1441 },
    (_, i) =>
      `soak elapsed=${60 * i}s tasks=${30 * i} reads=${168 * i} sessions=${30 * i} goroutines=18 live_bytes=9000000 gc=${i} fd=16 pool=2 db_bytes=30000000 task_bytes=1100000 queue=0`,
  ),
  "growth samples=1441 db_bytes=0 task_bytes=0",
  "growth median_live_bytes=0 goroutines=0 fd=0 pool=0",
  "cycles [{alerts succeeded 8640 10} {configuration succeeded 8640 10} {health succeeded 8640 10} {performance succeeded 8640 10} {probe succeeded 8640 10}]",
  "recovered performance before/after restart 2 2 elapsed 11s",
  "history series checked 1",
  "--- PASS: TestSatelliteHTTPS (86460s)",
  "    --- PASS: TestSatelliteHTTPS/dorado (86460s)",
  "finish=2026-12-22T08:01:03Z",
].join("\n");

test("完整连续记录通过，缺失、拼接和短测不通过", () => {
  assert.equal(inspectSoak(fixture).passed, true);
  for (const bad of [
    fixture.replace("alerts succeeded 8640", "alerts succeeded 8638"),
    fixture.replace("8640 10", "8640 21"),
    fixture.replace("gc=31 ", "gc=1 "),
    fixture.replace("probe succeeded", "probe failed"),
    "",
    fixture + "\n" + fixture,
    fixture.split("finish=")[0],
    fixture.replace("elapsed=86400s", "elapsed=86399s"),
    fixture.replace(
      "PASS: TestSatelliteHTTPS/dorado",
      "SKIP: TestSatelliteHTTPS/dorado",
    ),
    fixture.replace("history series checked 1", ""),
    fixture.replace("restart 2 2", "restart 2 0"),
    fixture.replace("growth samples=1441", "growth samples=1440"),
    fixture.replace("elapsed=3600s", "elapsed=0s"),
    fixture.replace("queue=0", ""),
  ])
    assert.equal(inspectSoak(bad).passed, false);
});
