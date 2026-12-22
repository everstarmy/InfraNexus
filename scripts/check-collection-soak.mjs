// Read the filtered trace from collection-soak.sh. Never echo raw log lines.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function inspectSoak(log) {
  const lines = log
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const starts = lines.filter((line) => line.startsWith("start="));
  const ends = lines.filter((line) => line.startsWith("finish="));
  const samples = lines
    .filter((line) => line.includes("soak elapsed="))
    .map((line) =>
      Object.fromEntries(
        Array.from(line.matchAll(/(\w+)=(\d+)s?(?=\s|$)/g), ([, key, n]) => [
          key,
          Number(n),
        ]),
      ),
    );
  const last = samples.at(-1);
  const issues = [];
  const duration =
    (Date.parse(ends[0]?.slice(7)) - Date.parse(starts[0]?.slice(6))) / 1000;
  const utc = /^(start|finish)=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
  if (
    !utc.test(starts[0]) ||
    !utc.test(ends[0]) ||
    starts.length !== 1 ||
    ends.length !== 1 ||
    lines.at(-1) !== ends[0] ||
    !(duration >= 86400)
  )
    issues.push("缺少单次完整的 24 小时起止记录");
  if (lines.some((line) => /--- (FAIL|SKIP):|^FAIL|^panic:/.test(line)))
    issues.push("存在失败、跳过或超时");
  const required = [
    "elapsed",
    "tasks",
    "reads",
    "sessions",
    "goroutines",
    "live_bytes",
    "gc",
    "fd",
    "pool",
    "db_bytes",
    "task_bytes",
    "queue",
  ];
  if (
    !last ||
    samples[0].elapsed > 60 ||
    last.elapsed < 86400 ||
    !last.tasks ||
    !last.reads ||
    !last.sessions ||
    last.elapsed > duration ||
    samples.some(
      (point, i) =>
        required.some((key) => !Number.isSafeInteger(point[key])) ||
        point.db_bytes > 4 * 2 ** 30 ||
        (i > 0 &&
          (point.elapsed < samples[i - 1].elapsed ||
            point.elapsed - samples[i - 1].elapsed > 120 ||
            ["tasks", "reads", "sessions", "gc"].some(
              (key) => point[key] < samples[i - 1][key],
            ))),
    )
  )
    issues.push("采样时长、连续性、字段或容量不满足长测要求");
  const cycles = lines.find((line) => line.includes("cycles [")) ?? "";
  const capabilities = [
    "alerts",
    "configuration",
    "health",
    "performance",
    "probe",
  ];
  const results = [...cycles.matchAll(/\{(\w+) succeeded\s+(\d+) ([\d.]+)\}/g)];
  if (
    results.length !== capabilities.length ||
    capabilities.some(
      (name) =>
        !results.some(
          ([, key, count, interval]) =>
            key === name && Number(count) >= 8639 && Number(interval) <= 20,
        ),
    )
  )
    issues.push("五种能力的成功周期数或最大间隔未达标");
  const markers = [
    /growth samples=(\d+) /,
    /growth median_live_bytes=/,
    /cycles \[/,
    /recovered performance before\/after restart [1-9]\d* [1-9]\d* elapsed /,
    /history series checked [1-9]\d*$/,
    /^--- PASS: TestSatelliteHTTPS /,
    /^--- PASS: TestSatelliteHTTPS\/dorado /,
  ];
  const growth = log.match(markers[0]);
  if (
    Number(growth?.[1]) !== samples.length ||
    !markers.every((re) => lines.filter((line) => re.test(line)).length === 1)
  )
    issues.push("缺少增长统计、重启补传、历史查询或指定用例通过记录");
  return {
    passed: issues.length === 0,
    samples: samples.length,
    elapsed: last?.elapsed ?? 0,
    tasks: last?.tasks ?? 0,
    lastQueue: last?.queue ?? null,
    issues,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const result = inspectSoak(readFileSync(process.argv[2], "utf8"));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.passed ? 0 : 1;
  } catch {
    console.error("无法读取长测记录，请提供 collection-soak.sh 的单次输出文件");
    process.exitCode = 2;
  }
}
