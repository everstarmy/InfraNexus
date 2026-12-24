import { formatSpecSummary } from "@/components/receiving/receiving-meta"
import { useState } from "react"
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query"
import { useConfirm } from "@/components/common/confirm-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { formatDateTime } from "@/lib/format"
import { notify } from "@/lib/notify"
import {
  getLedger,
  getConfigVersions,
  reviewHardware,
  type Evidence,
  type Ledger,
  type Part,
} from "@/services/device-history"
import { useAuth } from "@/stores/auth-context"
import { configuration, instant, differences, observed, installed, unitLabel } from "./history-diff"
import type { Device } from "./equipment-data"

function partLabel(p: Part) {
  return [
    p.model || p.kind,
    p.spec ? formatSpecSummary(p.spec) : "",
    p.serial,
    p.slot,
    p.quantity > 1 ? "× " + p.quantity : "",
    p.placement === "stored" ? "入库备件" : "",
  ]
    .filter(Boolean)
    .join(" · ")
}

function Diff({ left, right }: { left: Map<string, string>; right: Map<string, string> }) {
  const items = differences(left, right)
  return (
    <div className="max-h-80 overflow-auto rounded-lg border text-sm">
      {items.length === 0 ? (
        <p className="p-3 text-muted-foreground">所选记录一致</p>
      ) : (
        items.map((x) => (
          <div
            className="grid grid-cols-12 gap-2 border-b p-3 wrap-anywhere last:border-0"
            key={x.key}
          >
            <strong className="col-span-12 md:col-span-4">{x.key}</strong>
            <span className="col-span-6 text-muted-foreground md:col-span-4">
              {x.from ?? "未记录"}
            </span>
            <span className="col-span-6 md:col-span-4">→ {x.to ?? "未记录"}</span>
          </div>
        ))
      )}
    </div>
  )
}
function useVersion(id: string, version: number, at: string) {
  return useQuery({
    queryKey: ["device-config", id, version, at],
    enabled: version > 0,
    queryFn: async ({ signal }) =>
      (await getConfigVersions(id, { version, at: at || undefined }, signal)).data[0] ?? null,
  })
}
function ConfigPanel({ id, at }: { id: string; at: string }) {
  const [before, setBefore] = useState<number>()
  const [first, setFirst] = useState<number>()
  const [second, setSecond] = useState<number>()
  const list = useQuery({
    queryKey: ["device-config-list", id, at, before],
    queryFn: async ({ signal }) =>
      (await getConfigVersions(id, { at: at || undefined, before }, signal)).data,
  })
  const versions = list.data ?? []
  const a = first ?? versions[1]?.version ?? 0,
    b = second ?? versions[0]?.version ?? 0
  const left = useVersion(id, a, at),
    right = useVersion(id, b, at)
  return (
    <section className="space-y-3">
      <h3 className="font-semibold">业务配置版本</h3>
      {list.isError ? (
        "配置历史加载失败"
      ) : list.isPending ? (
        "正在读取版本…"
      ) : !versions.length ? (
        "该时间范围内没有完整采样"
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              items={versions.map((v) => ({
                value: String(v.version),
                label: `V${v.version} · ${formatDateTime(v.observed_at)}`,
              }))}
              value={String(b)}
              onValueChange={(next) => next && setSecond(Number(next))}
            >
              <SelectTrigger aria-label="选择历史配置" className="min-w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {versions.map((v) => (
                  <SelectItem key={v.version} value={String(v.version)}>
                    V{v.version} · {formatDateTime(v.observed_at)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {versions.at(-1)!.version > 1 && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setBefore(versions.at(-1)!.version)
                  setFirst(undefined)
                  setSecond(undefined)
                }}
              >
                更早版本
              </Button>
            )}
            {before && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setBefore(undefined)
                  setFirst(undefined)
                  setSecond(undefined)
                }}
              >
                返回最新
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {(["对比起始版本", "对比目标版本"] as const).map((label, i) => (
              <label className="flex items-center gap-2" key={label}>
                {label}
                <Input
                  className="max-w-24"
                  type="number"
                  min={i ? 1 : 0}
                  step={1}
                  value={i ? b : a}
                  onChange={(e) => (i ? setSecond : setFirst)(Number(e.target.value))}
                />
              </label>
            ))}
            <Button variant="ghost" size="sm" onClick={() => setFirst(0)}>
              查看目标全量
            </Button>
          </div>
          {right.isError || left.isError ? (
            "版本读取失败"
          ) : !b || right.data === null || left.data === null ? (
            "版本不存在"
          ) : right.data && (!a || left.data) ? (
            <>
              <p className="text-muted-foreground">
                {right.data.source} · V{b} 首次观测 {formatDateTime(right.data.observed_at)} ·
                最近观测 {formatDateTime(right.data.last_seen_at)}
              </p>
              <Diff
                left={left.data ? configuration(left.data) : new Map()}
                right={configuration(right.data)}
              />
            </>
          ) : (
            "正在读取快照…"
          )}
        </>
      )}
    </section>
  )
}
function Review({ id, item, ledger }: { id: string; item: Evidence; ledger: Ledger }) {
  const [note, setNote] = useState(""),
    [action, setAction] = useState("")
  const confirm = useConfirm(),
    client = useQueryClient()
  const actions = new Map<string, string>()
  for (const p of ledger.allocations) {
    if (p.end_action_id && p.ended_at && p.end_order)
      actions.set(
        p.end_action_id,
        p.end_order + " · " + formatDateTime(p.ended_at) + " 拆离 " + partLabel(p),
      )
    if (p.start_action_id && p.start_order)
      actions.set(
        p.start_action_id,
        p.start_order + " · " + formatDateTime(p.recorded_at) + " 装入 " + partLabel(p),
      )
  }
  const save = useMutation({
    mutationFn: () => reviewHardware(id, item.id, action, note),
    onSuccess: () => {
      notify.success("核查结论已登记")
      void client.invalidateQueries({ queryKey: ["hardware-history", id] })
    },
    onError: (e) => notify.apiError(e, "核查登记失败"),
  })
  if (item.reviewed_at)
    return (
      <p className="wrap-anywhere">
        已核查 · {formatDateTime(item.reviewed_at)} · {item.note} ·{" "}
        {item.action_id ? (actions.get(item.action_id) ?? "已关联工单") : "无需变更"}
      </p>
    )
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        items={[
          { value: "__none__", label: "核实无需变更" },
          ...[...actions].map(([k, v]) => ({ value: k, label: v })),
        ]}
        value={action === "" ? "__none__" : action}
        onValueChange={(next) => setAction(!next || next === "__none__" ? "" : next)}
      >
        <SelectTrigger aria-label="关联装拆记录" className="max-w-full min-w-36">
          <SelectValue placeholder="核实无需变更" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__none__">核实无需变更</SelectItem>
          {[...actions].map(([k, v]) => (
            <SelectItem key={k} value={k}>
              {v}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input
        aria-label="核查结论"
        className="min-w-0 flex-1"
        placeholder="填写现场核查依据"
        maxLength={500}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <Button
        disabled={!note.trim() || save.isPending || save.isSuccess}
        onClick={async () => {
          if (
            await confirm({
              title: "登记本次核查结论？",
              description: "登记后无法覆盖，不会修改库存或装机台账。",
            })
          )
            save.mutate()
        }}
      >
        登记核查
      </Button>
    </div>
  )
}
function useEvidence(id: string, at: string, records: Evidence[] | undefined, version?: number) {
  const existing = records?.find((x) => x.version === version)
  const remote = useQuery({
    queryKey: ["hardware-history", id, at, version],
    enabled: !!records && !!version && !existing,
    queryFn: async ({ signal }) =>
      (await getLedger(id, at, signal, version)).data.observations[0] ?? null,
  })
  return existing ?? (remote.isError ? null : remote.data)
}
function HardwarePanel({ id, at }: { id: string; at: string }) {
  const { can } = useAuth()
  const query = useQuery({
    queryKey: ["hardware-history", id, at],
    queryFn: async ({ signal }) => (await getLedger(id, at, signal)).data,
  })
  const [from, setFrom] = useState<string>(),
    [to, setTo] = useState<string>()
  const [older, setOlder] = useState<number>(),
    [newer, setNewer] = useState<number>()
  const h = query.data
  const records = h?.observations
  const start = older ?? records?.[1]?.version
  const end = newer ?? records?.[0]?.version
  const previous = useEvidence(id, at, records, start)
  const item = useEvidence(id, at, records, end)
  if (!h) return <p>{query.isError ? "硬件履历读取失败" : "正在读取硬件履历…"}</p>
  const times = [
    ...new Set(h.allocations.flatMap((p) => [p.recorded_at, ...(p.ended_at ? [p.ended_at] : [])])),
  ]
    .filter((t) => !at || instant(t) <= instant(at))
    .sort((a, b) => instant(a) - instant(b))
  const current = installed(h.allocations, !to || to === "at" ? at : to)
  const views: [string, string[]][] = [
    ["原始采购", h.purchased.map((p) => partLabel(p) + (p.required ? " · 必配" : " · 选配"))],
    ["到货验收", h.accepted.map(partLabel)],
    ["装机记录", current.map(partLabel)],
    ["实际观测", item?.parts.map(unitLabel) ?? []],
  ]
  const index = (items: Part[]) => new Map(items.map((p) => [p.id, partLabel(p)]))

  return (
    <section className="space-y-3">
      <h3 className="font-semibold">硬件履历</h3>
      <p className="text-muted-foreground">
        采购批次 {h.purchase} · {h.device_model} · 验收{" "}
        {h.accepted_at ? formatDateTime(h.accepted_at) : "未知"}
      </p>
      <div className="grid grid-cols-12 gap-3">
        {views.map(([label, parts]) => (
          <article
            className="col-span-12 rounded-lg border p-3 sm:col-span-6 xl:col-span-3"
            key={label}
          >
            <h4 className="mb-2 font-medium">{label}</h4>
            <ul className="max-h-52 space-y-1 overflow-auto text-muted-foreground wrap-anywhere">
              {parts.length ? parts.map((v, i) => <li key={i}>{v}</li>) : <li>暂无记录</li>}
            </ul>
          </article>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span>装机对比</span>
        {["装机起点", "装机终点"].map((label, i) => {
          const items = [
            ...(!i ? [{ value: "receipt", label: "验收装机" }] : []),
            ...(i === 1 ? [{ value: "at", label: at ? "指定时点" : "当前装机" }] : []),
            ...times.map((t, j) => ({ value: t, label: `#${j + 1} ${formatDateTime(t)}` })),
          ]
          return (
            <Select
              key={label}
              items={items}
              value={i ? (to ?? "at") : (from ?? "receipt")}
              onValueChange={(next) => next && (i ? setTo : setFrom)(next)}
            >
              <SelectTrigger aria-label={label} className="min-w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {items.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )
        })}
      </div>
      <Diff
        left={index(
          !from || from === "receipt"
            ? h.accepted.filter((p) => p.placement === "installed")
            : installed(h.allocations, from),
        )}
        right={index(current)}
      />
      {h.observations.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span>观测对比</span>
          {["观测起点", "观测终点"].map((label, i) => (
            <label key={label} className="flex items-center gap-2">
              {label}
              <Input
                type="number"
                className="max-w-24"
                min={1}
                max={records?.[0]?.version}
                value={(i ? end : start) ?? ""}
                onChange={(e) => (i ? setNewer : setOlder)(Number(e.target.value) || undefined)}
              />
            </label>
          ))}
          <Select
            items={[
              ...h.observations.map((o) => ({
                value: String(o.version),
                label: `V${o.version} · ${formatDateTime(o.observed_at)} ${o.reviewed_at ? "已核查" : "待核查"}`,
              })),
              ...(item && !records?.includes(item)
                ? [{ value: String(item.version), label: `V${item.version}` }]
                : []),
            ]}
            value={end !== undefined ? String(end) : undefined}
            onValueChange={(next) => next && setNewer(Number(next))}
          >
            <SelectTrigger aria-label="最近观测" className="min-w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {h.observations.map((o) => (
                <SelectItem key={o.id} value={String(o.version)}>
                  V{o.version} · {formatDateTime(o.observed_at)} {o.reviewed_at ? "已核查" : "待核查"}
                </SelectItem>
              ))}
              {item && !records?.includes(item) && (
                <SelectItem value={String(item.version)}>V{item.version}</SelectItem>
              )}
            </SelectContent>
          </Select>
        </div>
      )}
      {(item === null || previous === null) && <p>未找到指定时点内的观测版本</p>}
      {item && (!start || previous) && (
        <>
          <p className="text-muted-foreground">
            {item.source} · 最近观测 {formatDateTime(item.last_seen_at)} ·
            仅显示采集可见的部件。序列号未知时按槽位对照，不能据此确认换件。
          </p>
          <Diff left={observed(previous?.parts ?? [])} right={observed(item.parts)} />
          {(can("collection:hardware-review") || item.reviewed_at) && (
            <Review key={item.id} id={id} item={item} ledger={h} />
          )}
        </>
      )}
    </section>
  )
}
export default function DeviceHistory({ device }: { device: Device }) {
  const { can } = useAuth()
  const [date, setDate] = useState("")
  const at = date && Number.isFinite(Date.parse(date)) ? new Date(date).toISOString() : ""
  const hardware = can("collection:hardware-history"),
    config =
      can("collection:config-history") &&
      (device.category === "fc_switch" ||
        device.observation?.source === "huawei.oceanstor" ||
        device.observation?.source === "h3c.redfish")
  if (!hardware && !config) return null
  return (
    <div className="mb-4 space-y-5 rounded-xl border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-semibold">配置追溯</h2>
        <label className="flex items-center gap-2">
          截至
          <Input
            type="datetime-local"
            step="1"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        {date && (
          <Button size="sm" variant="outline" onClick={() => setDate("")}>
            回到当前
          </Button>
        )}
      </div>
      {hardware && <HardwarePanel key={"h" + at} id={device.id} at={at} />}
      {config && <ConfigPanel key={"c" + at} id={device.id} at={at} />}
    </div>
  )
}
