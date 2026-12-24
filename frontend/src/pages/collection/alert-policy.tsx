import { useEffect, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { CalendarDays, BellRing, SlidersHorizontal, History } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useAuth } from "@/stores/auth-context"
import { useConfirm } from "@/components/common/confirm-dialog"
import { notify } from "@/lib/notify"
import { getErrorMessage } from "@/lib/api-error"
import { formatDateTime } from "@/lib/format"
import {
  policy,
  type Config,
  type PolicyPage,
  type Rules,
  type StorageRules,
  type Maintenance,
} from "@/services/alert-policy"

type Numeric = Exclude<keyof Rules, "inbox" | "external">
type Section = [string, string, [Numeric, string, number, number][]]
const storageFields: [keyof StorageRules, string, number, number][] = [
  ["budget_mib", "时序预算 MiB", 0, 2 ** 40],
  ["warn_pct", "容量警告百分比", 2, 100],
  ["clear_pct", "容量恢复百分比", 1, 99],
  ["days", "预计耗尽天数", 1, 365],
  ["backlog_min", "聚合积压分钟", 1, 1440],
  ["silence_min", "维护采样中断分钟", 2, 60],
]
const fields: Section[] = [
  [
    "卫星链路",
    "心跳超过 30 秒即暂停关联通知。以下离线阈值只控制告警。",
    [
      ["offline_sec", "离线秒数", 30, 3600],
      ["backlog_min", "持续积压分钟", 1, 1440],
    ],
  ],
  [
    "调度超载",
    "滞后达到阈值或跳过周期持续增加时计时。",
    [
      ["lag_sec", "触发秒数", 2, 3600],
      ["lag_clear_sec", "恢复低于秒数", 1, 3599],
      ["overload_sec", "持续秒数", 15, 3600],
    ],
  ],
  [
    "自动采集成功率",
    "统计最近 15 分钟已执行并结束的自动任务。",
    [
      ["min_tasks", "最少任务数", 1, 1000000],
      ["rate_pct", "低于百分比", 1, 99],
      ["rate_clear_pct", "恢复百分比", 2, 100],
    ],
  ],
  ["数据新鲜度", "缺少样本或超过两个采集周期时计时。", [["stale_min", "持续未更新分钟", 1, 1440]]],
  [
    "磁盘可用空间",
    "低于严重阈值直接升级，达到恢复阈值后复核。",
    [
      ["disk_mib", "警告 MiB", 2, 1073741823],
      ["disk_critical_mib", "严重 MiB", 1, 1073741822],
      ["disk_clear_mib", "恢复 MiB", 3, 1073741824],
    ],
  ],
  [
    "重复提醒与超时升级",
    "间隔或升级时间填 0 关闭该功能。未确认且异常持续时累计，抑制时暂停。",
    [
      ["repeat_min", "提醒间隔分钟", 0, 1440],
      ["repeat_limit", "每条最多提醒次数", 1, 100],
      ["escalate_min", "升级为严重分钟", 0, 10080],
    ],
  ],
]
function validate(r: Rules) {
  for (const [, , items] of fields)
    for (const [k, label, min, max] of items)
      if (!Number.isInteger(r[k]) || r[k] < min || r[k] > max)
        return label + " 应为 " + min + " 至 " + max + " 之间的整数"
  if (r.lag_clear_sec >= r.lag_sec) return "调度恢复阈值应低于触发阈值"
  if (r.rate_clear_pct <= r.rate_pct) return "成功率恢复阈值应高于触发阈值"
  if (!(r.disk_critical_mib < r.disk_mib && r.disk_mib < r.disk_clear_mib))
    return "磁盘阈值应按严重、警告、恢复依次递增"
}
const panel = "col-span-12 min-w-0 space-y-2.5 rounded-2xl border border-border bg-card p-4 shadow-[var(--shadow-card)]"
function Calendar({
  windows,
  groups,
  onChange,
  manage,
}: {
  windows: Maintenance[]
  groups: string[]
  onChange: (w: Maintenance[]) => void
  manage: boolean
}) {
  const [name, setName] = useState(""),
    [group, setGroup] = useState(""),
    [start, setStart] = useState(""),
    [end, setEnd] = useState(""),
    [weeks, setWeeks] = useState(1)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000)
    return () => clearInterval(timer)
  }, [])
  function add() {
    const a = new Date(start),
      b = new Date(end)
    if (
      !name.trim() ||
      !(a < b) ||
      +b - +a > 366 * 86400000 ||
      +b <= Date.now() ||
      !Number.isInteger(weeks) ||
      weeks < 1 ||
      weeks > 52 ||
      windows.length + weeks > 500
    )
      return notify.error("请填写名称、有效起止时间和 1 至 52 次重复，最多保留 500 个窗口")
    const next = [...windows]
    for (let i = 0; i < weeks; i++) {
      next.push({ name: name.trim(), group, start: a.toISOString(), end: b.toISOString() })
      a.setDate(a.getDate() + 7)
      b.setDate(b.getDate() + 7)
    }
    onChange(next.sort((a, b) => a.start.localeCompare(b.start)))
    setName("")
    setStart("")
    setEnd("")
    setWeeks(1)
  }
  return (
    <section className={panel}>
      <h2 className="flex items-center gap-2 font-medium">
        <CalendarDays className="size-4" />
        维护日历 · {windows.length}
      </h2>
      <p className="text-sm text-muted-foreground">
        按浏览器当地时间排期，重叠窗口全部结束后恢复通知。每周重复会生成独立窗口。
        {Intl.DateTimeFormat().resolvedOptions().timeZone}
      </p>
      {manage && (
        <div className="grid grid-cols-12 items-end gap-3 text-sm">
          <label className="col-span-12 md:col-span-4 xl:col-span-2">
            维护名称
            <Input maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="col-span-12 md:col-span-4 xl:col-span-2">
            维护范围
            <Select
              value={group || "__all__"}
              items={[
                { value: "__all__", label: "全部节点" },
                ...groups.map((g) => ({ value: g, label: g })),
              ]}
              onValueChange={(next) => setGroup(!next || next === "__all__" ? "" : next)}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">全部节点</SelectItem>
                {groups.map((g) => (
                  <SelectItem key={g} value={g}>
                    {g}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <label className="col-span-12 min-w-0 md:col-span-4 xl:col-span-3">
            开始时间
            <Input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label className="col-span-12 min-w-0 md:col-span-4 xl:col-span-3">
            结束时间
            <Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>
          <label className="col-span-6 md:col-span-4 xl:col-span-2">
            每周重复次数
            <Input
              type="number"
              min={1}
              max={52}
              value={weeks}
              onChange={(e) => setWeeks(Number(e.target.value))}
            />
          </label>
          <Button
            className="col-span-6 md:col-span-4 xl:col-span-2"
            variant="outline"
            onClick={add}
          >
            添加窗口
          </Button>
        </div>
      )}
      {!windows.length && <p className="py-3 text-sm text-muted-foreground">暂无维护安排</p>}
      <ol className="divide-y">
        {windows.map((w, i) => (
          <li key={i} className="flex flex-wrap items-center gap-3 py-3 text-sm">
            <span className="rounded-md bg-muted px-2 py-1 text-xs">
              {now < Date.parse(w.start) ? "待开始" : now < Date.parse(w.end) ? "维护中" : "已结束"}
            </span>
            <b className="break-all">{w.name}</b>
            <span>{w.group || "全部节点"}</span>
            <span className="text-muted-foreground">
              {formatDateTime(w.start)} 至 {formatDateTime(w.end)}
            </span>
            {manage && (
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto text-destructive"
                onClick={() => onChange(windows.filter((_, j) => i !== j))}
              >
                移除
              </Button>
            )}
          </li>
        ))}
      </ol>
    </section>
  )
}
export default function AlertPolicy() {
  const { can, user } = useAuth()
  const q = useQuery({
    queryKey: ["alert-policy", user?.id],
    queryFn: async ({ signal }) => (await policy.read(signal)).data,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  })
  if (!q.data)
    return (
      <div className="p-4">
        {q.error ? (
          <>
            <p role="alert">{getErrorMessage(q.error)}</p>
            <Button onClick={() => void q.refetch()}>重试</Button>
          </>
        ) : (
          "正在读取告警策略…"
        )}
      </div>
    )
  return (
    <Editor
      key={user?.id}
      page={q.data}
      manage={can("collection:alert-policy:manage")}
      reload={() => q.refetch()}
    />
  )
}
function Editor({
  page,
  manage,
  reload,
}: {
  page: PolicyPage
  manage: boolean
  reload: () => Promise<{ data?: PolicyPage; isError: boolean }>
}) {
  const [base, setBase] = useState(page),
    [draft, setDraft] = useState<Config>(page.config),
    [group, setGroup] = useState(""),
    [busy, setBusy] = useState(false)
  const confirm = useConfirm(),
    client = useQueryClient()
  const groups = [
    ...new Set([
      ...Object.keys(base.nodes),
      ...Object.keys(draft.groups),
      ...draft.windows.map((w) => w.group),
    ]),
  ]
    .filter(Boolean)
    .sort()
  const override = Object.hasOwn(draft.groups, group)
  const rule = override ? draft.groups[group] : draft.global
  const dirty = JSON.stringify(base.config) !== JSON.stringify(draft)
  function update(r: Rules) {
    setDraft(
      group ? { ...draft, groups: { ...draft.groups, [group]: r } } : { ...draft, global: r },
    )
  }
  function inherit() {
    const next = { ...draft.groups }
    delete next[group]
    setDraft({ ...draft, groups: next })
  }
  async function sync() {
    const result = await reload()
    if (!result.data || result.isError) return notify.error("重新读取失败，请刷新后核对版本")
    setBase(result.data)
    setDraft(result.data.config)
    setGroup("")
  }
  async function save() {
    for (const [key, label, min, max] of storageFields) {
      const value = draft.storage[key]
      if (!Number.isInteger(value) || value < min || value > max) {
        setGroup("")
        return notify.error(label + " 应为 " + min + " 至 " + max + " 之间的整数")
      }
    }
    if (draft.storage.clear_pct >= draft.storage.warn_pct) {
      setGroup("")
      return notify.error("容量恢复百分比应低于警告百分比")
    }
    for (const [g, r] of Object.entries({ "": draft.global, ...draft.groups })) {
      const err = validate(r)
      if (err) {
        setGroup(g)
        return notify.error((g || "全局") + " · " + err)
      }
    }
    if (
      !(await confirm({
        title: "发布告警策略？",
        description:
          "将同时发布全局策略、" +
          Object.keys(draft.groups).length +
          " 个分组策略和 " +
          draft.windows.length +
          " 个维护窗口。通知过滤立即生效，阈值在下一轮评估时应用。",
        confirmText: "确认发布",
      }))
    )
      return
    setBusy(true)
    try {
      await policy.publish(base.revision, draft)
      notify.success("告警策略已发布")
      await sync()
      await client.invalidateQueries({ queryKey: ["incidents"] })
    } catch (e) {
      notify.error(getErrorMessage(e) + "。如版本已变更，请重新加载后再编辑。")
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="grid min-w-0 grid-cols-12 gap-3">
      <header className="col-span-12 flex flex-wrap items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 shadow-[var(--shadow-card)]">
        <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-[22px]">告警策略中心</h1>
        <span className="font-mono text-xs text-muted-foreground">
          v{base.revision} · {dirty ? "待发布": manage ? "已生效": "只读"}
        </span>
        <Button
          variant="outline"
          className="ml-auto"
          disabled={busy}
          onClick={async () => {
            if (
              !dirty ||
              (await confirm({
                title: "放弃修改并重新加载？",
                description: "本地未发布的修改将丢失。",
              }))
            )
              await sync()
          }}
        >
          重新加载
        </Button>
        {manage && (
          <Button disabled={!dirty || busy} onClick={save}>
            发布策略
          </Button>
        )}
      </header>
      <section className={panel + " flex flex-wrap items-center gap-3 space-y-0"}>
        <SlidersHorizontal className="size-4" />
        <Select
          value={group || "__global__"}
          items={[
            { value: "__global__", label: "全局默认" },
            ...groups.map((g) => ({
              value: g,
              label: `${g} · ${base.nodes[g] ?? 0} 个节点`,
            })),
          ]}
          onValueChange={(next) => setGroup(!next || next === "__global__" ? "" : next)}
        >
          <SelectTrigger aria-label="策略范围" className="min-w-36 max-w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__global__">全局默认</SelectItem>
            {groups.map((g) => (
              <SelectItem key={g} value={g}>
                {g} · {base.nodes[g] ?? 0} 个节点
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-sm text-muted-foreground">
          {group
            ? override
              ? "独立策略，后续全局修改不会覆盖"
              : "继承全局设置"
            : "适用于中心及未独立配置的卫星组"}
        </span>
        {group && manage && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => (override ? inherit() : update({ ...rule }))}
          >
            {override ? "恢复继承" : "创建分组策略"}
          </Button>
        )}
      </section>
      <fieldset
        disabled={!manage || busy || (!!group && !override)}
        className="col-span-12 grid min-w-0 grid-cols-12 gap-3"
      >
        {!group && (
          <section className={panel}>
            <h2 className="font-medium">时序数据库告警</h2>
            <p className="text-sm text-muted-foreground">
              仅在中心启用时序存储时生效，使用全局通知和维护日历。预算填 0
              沿用整库预算，两者都未设置时不判定容量耗尽。
            </p>
            <div className="grid grid-cols-12 gap-3">
              {storageFields.map(([key, label, min, max]) => (
                <label
                  key={key}
                  className="col-span-12 space-y-1 text-sm sm:col-span-4 xl:col-span-2"
                >
                  {label}
                  <Input
                    type="number"
                    min={min}
                    max={max}
                    value={Number.isNaN(draft.storage[key]) ? "" : draft.storage[key]}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        storage: { ...draft.storage, [key]: e.target.valueAsNumber },
                      })
                    }
                  />
                </label>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              达到警告占比或预计在设定天数内耗尽时触发，达到预算时升级为严重。清理失败、压缩失败和容量采样失败分别触发告警。等待聚合时暂停清理。
            </p>
          </section>
        )}
        {fields.map(([title, hint, items]) => (
          <section key={title} className={panel + " lg:col-span-6"}>
            <h2 className="font-medium">{title}</h2>
            <p className="text-sm text-muted-foreground">{hint}</p>
            <div className="grid grid-cols-12 gap-3">
              {items.map(([k, label, min, max]) => (
                <label key={k} className="col-span-12 space-y-1 text-sm sm:col-span-4">
                  {label}
                  <Input
                    type="number"
                    min={min}
                    max={max}
                    value={Number.isNaN(rule[k]) ? "" : rule[k]}
                    onChange={(e) => update({ ...rule, [k]: e.target.valueAsNumber })}
                  />
                </label>
              ))}
            </div>
          </section>
        ))}
        <section className={panel}>
          <h2 className="flex items-center gap-2 font-medium">
            <BellRing className="size-4" />
            分级通知
          </h2>
          <div className="flex flex-wrap gap-4 text-sm">
            {(["inbox", "external"] as const).map((k) => (
              <label key={k}>
                {k === "inbox" ? "站内通知" : "外发通道"}
                <Select
                  value={rule[k]}
                  items={{
                    warning: "警告及严重",
                    critical: "仅严重",
                  }}
                  onValueChange={(next) => {
                    if (next) update({ ...rule, [k]: next })
                  }}
                >
                  <SelectTrigger className="min-w-32">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="warning">警告及严重</SelectItem>
                    <SelectItem value="critical">仅严重</SelectItem>
                  </SelectContent>
                </Select>
              </label>
            ))}
          </div>
          <p className="text-sm text-muted-foreground">
            沿用已启用通道、接收权限和通道等级限制。确认后停止提醒和超时升级，实际故障加重仍会通知。
          </p>
        </section>
      </fieldset>
      <fieldset className="col-span-12 min-w-0" disabled={busy}>
        <Calendar
          groups={groups}
          windows={draft.windows}
          manage={manage}
          onChange={(windows) => setDraft({ ...draft, windows })}
        />
      </fieldset>
      <details className={panel}>
        <summary className="cursor-pointer">最近发布记录</summary>
        {base.history?.map((h) => (
          <p className="break-all text-sm" key={h.revision}>
            版本 {h.revision} · {formatDateTime(h.at)} · 操作人 {h.actor}
          </p>
        ))}
        {!base.history?.length && (
          <p className="text-sm text-muted-foreground">当前使用系统默认策略</p>
        )}
      </details>
      {dirty && manage && (
        <Button className="col-span-12 justify-self-end" disabled={busy} onClick={save}>
          发布全部修改
        </Button>
      )}
    </div>
  )
}
