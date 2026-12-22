import { useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { DataTable, type ColumnDef } from "@/components/data-table"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { NativeSelect } from "@/components/ui/native-select"
import { useConfirm } from "@/components/common/confirm-dialog"
import { useAuth } from "@/stores/auth-context"
import { incidents, type Incident } from "@/services/incidents"
import { formatDateTime as date } from "@/lib/format"
import { notify } from "@/lib/notify"
import { getErrorMessage } from "@/lib/api-error"
const labels: Record<string, string> = {
  platform: "平台监控",
  offline_hold: "离线自动抑制",
  offline_release: "恢复上报并解除抑制",
  open: "待确认",
  acknowledged: "已确认",
  closed: "人工关闭",
  recovered: "已恢复",
  opened: "触发",
  repeated: "重复",
  late: "晚到或等时",
  unverified: "时序待核实",
  verifying: "恢复复核",
  clear: "恢复证据",
  reminder: "重复提醒",
  escalated: "升级",
  rule: "规则抑制",
  maintenance: "设备维护",
  dependency: "依赖故障",
  release: "解除抑制",
  repair: "关联维修",
  flapping: "频繁抖动",
  health: "健康采集",
  manual: "人工操作",
  transient: "瞬时超时",
}
function Pager({
  offset,
  more,
  set,
}: {
  offset: number
  more?: boolean
  set: (n: number) => void
}) {
  return offset || more ? (
    <div className="flex gap-2">
      <Button variant="outline" disabled={!offset} onClick={() => set(offset - 100)}>
        上一批
      </Button>
      <Button variant="outline" disabled={!more} onClick={() => set(offset + 100)}>
        下一批
      </Button>
    </div>
  ) : null
}
function Detail({ id }: { id: string }) {
  const { can } = useAuth(),
    client = useQueryClient(),
    confirm = useConfirm()
  const [offset, setOffset] = useState(0),
    [note, setNote] = useState(""),
    [action, setAction] = useState("acknowledged"),
    [reference, setReference] = useState(""),
    [starts, setStarts] = useState(""),
    [until, setUntil] = useState(""),
    [busy, setBusy] = useState(false)
  const query = useQuery({
    queryKey: ["incidents", id, offset],
    queryFn: async ({ signal }) => (await incidents.list({ id, offset }, signal)).data,
    refetchInterval: 15000,
  })
  const a = query.data?.items[0]
  const timed = ["rule", "maintenance", "dependency"].includes(action)
  async function submit(op: string, ref?: string) {
    if (!note.trim()) return notify.error("请填写处置说明")
    if (op !== "release" && timed && !until) return notify.error("请选择结束时间")
    if (["dependency", "repair"].includes(op) && !ref) return notify.error("请填写关联记录 ID")
    if (
      !(await confirm({
        title: labels[op] + "？",
        description:
          op === "closed" ? "关闭后再次触发将创建新的告警实例。" : "本次操作将记入处置时间线。",
        confirmText: "确认提交",
      }))
    )
      return
    setBusy(true)
    try {
      await incidents.act(id, {
        action: op,
        note,
        reference: ref || undefined,
        starts: op !== "release" && timed && starts ? new Date(starts).toISOString() : undefined,
        until: op !== "release" && timed ? new Date(until).toISOString() : undefined,
      })
      notify.success("已记录处置")
      setNote("")
      setOffset(0)
      await client.invalidateQueries({ queryKey: ["incidents"] })
    } catch (e) {
      notify.error(getErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  if (query.error) return <p role="alert">{getErrorMessage(query.error)}</p>
  if (!a) return <p>正在加载告警…</p>
  const manage = can("collection:incidents:manage")
  return (
    <section className="space-y-3 rounded-lg border p-4 text-sm wrap-anywhere">
      <h2 className="font-semibold">
        {a.asset_code} · {a.title || a.resource} · {a.code} · {labels[a.state]}
      </h2>
      <p>
        首次 {date(a.first_at)} · 最近 {date(a.last_at)} · 规则 {a.rule} · 实例 {id}
      </p>
      {a.summary && <p className="rounded-md bg-muted p-3">{a.summary}</p>}
      {a.calendar_muted && <p>当前节点处于日历维护窗口，暂缓通知。全部适用窗口结束后自动复核。</p>}
      {a.auto_muted && (
        <p>卫星离线或恢复复核中，已自动暂停关联通知。重新取得有效数据后自动复评。</p>
      )}
      {a.pending > 0 && !a.ended_at && (
        <p>
          连续恢复证据 {a.pending} / {a.required}
        </p>
      )}
      {a.repair_id && <p>维修记录 {a.repair_id}</p>}
      {query.data?.holds?.map((h) => (
        <div key={h.id} className="rounded-md bg-muted p-2">
          {a.node_id && h.reason === "maintenance" ? "节点维护" : labels[h.reason]} ·{" "}
          {date(h.starts)} 至 {date(h.until_at)} · {h.note} {h.parent}
          {manage && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void submit("release", h.id)}
            >
              解除抑制
            </Button>
          )}
        </div>
      ))}
      {manage && (!a.ended_at || !!query.data?.holds?.length) && (
        <div className="flex flex-wrap items-end gap-2">
          <label>
            处置说明
            <Input value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          {!a.ended_at && (
            <>
              <NativeSelect
                aria-label="处置方式"
                value={action}
                onChange={(e) => {
                  setAction(e.target.value)
                  setReference("")
                }}
              >
                <option value="acknowledged" disabled={a.state !== "open"}>
                  确认故障
                </option>
                {["closed", "maintenance", "rule", "dependency", "repair"]
                  .filter((k) => !a.node_id || k !== "repair")
                  .map((k) => (
                    <option key={k} value={k} disabled={k === "repair" && !!a.repair_id}>
                      {a.node_id && k === "maintenance" ? "节点维护" : labels[k]}
                    </option>
                  ))}
              </NativeSelect>
              {timed && (
                <>
                  <label>
                    开始时间（默认立即）
                    <Input
                      type="datetime-local"
                      value={starts}
                      onChange={(e) => setStarts(e.target.value)}
                    />
                  </label>
                  <label>
                    结束时间
                    <Input
                      type="datetime-local"
                      value={until}
                      onChange={(e) => setUntil(e.target.value)}
                    />
                  </label>
                </>
              )}
              {["dependency", "repair"].includes(action) && (
                <label>
                  {action === "repair" ? "维修记录 ID" : "上游告警 ID"}
                  <Input value={reference} onChange={(e) => setReference(e.target.value.trim())} />
                </label>
              )}
              <Button
                disabled={busy || (action === "acknowledged" && a.state !== "open")}
                onClick={() => void submit(action, reference)}
              >
                提交处置
              </Button>
            </>
          )}
        </div>
      )}
      <h3 className="font-medium">处置时间线</h3>
      <ol className="divide-y">
        {query.data?.steps?.map((s) => (
          <li className="py-2" key={s.id}>
            <strong>{labels[s.action]}</strong> · {date(s.at)} · {labels[s.source] ?? s.source}{" "}
            {s.actor}
            <p>{s.note}</p>
            {s.evidence && !s.evidence.startsWith("00000000-") && (
              <small className="text-muted-foreground">证据 {s.evidence}</small>
            )}
          </li>
        ))}
      </ol>
      <Pager offset={offset} more={query.data?.more} set={setOffset} />
    </section>
  )
}
export default function Incidents() {
  const { can } = useAuth()
  const [params, setParams] = useSearchParams(),
    device = params.get("device") || undefined,
    id = params.get("id")
  const selected = params.get("scope")
  const scope = device
    ? "device"
    : selected === "platform" || selected === "device"
      ? selected
      : undefined
  const [history, setHistory] = useState(false),
    [offset, setOffset] = useState(0)
  const query = useQuery({
    queryKey: ["incidents", "list", scope, device, history, offset],
    queryFn: async ({ signal }) =>
      (await incidents.list({ scope, device, history, offset }, signal)).data,
    refetchInterval: 15000,
  })
  const columns: ColumnDef<Incident>[] = [
    { accessorKey: "asset_code", header: "设备 / 节点" },
    {
      accessorKey: "resource",
      header: "资源",
      cell: ({ row }) => (row.original.node_id ? "采集节点" : row.original.resource),
    },
    {
      accessorKey: "code",
      header: "故障 / 告警码",
      cell: ({ row }) => (
        <Button
          variant="link"
          onClick={() =>
            setParams({
              ...(device ? { device } : {}),
              ...(scope ? { scope } : {}),
              id: row.original.id,
            })
          }
        >
          {row.original.title || row.original.code}
        </Button>
      ),
    },
    {
      accessorKey: "level",
      header: "等级",
      cell: ({ row }) =>
        row.original.level === "critical" ? <span className="text-destructive">严重</span> : "警告",
    },
    {
      accessorKey: "state",
      header: "状态",
      cell: ({ row }) =>
        labels[row.original.state] +
        (row.original.calendar_muted
          ? " · 日历维护"
          : row.original.auto_muted
            ? " · 离线抑制"
            : row.original.suppressed
              ? " · 通知抑制"
              : ""),
    },
    { accessorKey: "occurrences", header: "触发次数" },
    { accessorKey: "last_at", header: "最近触发", cell: ({ row }) => date(row.original.last_at) },
  ]
  return (
    <div className="grid grid-cols-12 gap-4 p-4">
      <div className="col-span-12 min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-lg font-semibold">采集告警</h1>
          {!device && (
            <NativeSelect
              aria-label="告警来源"
              value={scope ?? ""}
              onChange={(e) => {
                setParams(e.target.value ? { scope: e.target.value } : {})
                setOffset(0)
              }}
            >
              <option value="">全部来源</option>
              <option value="platform">平台告警</option>
              <option value="device">设备告警</option>
            </NativeSelect>
          )}
          <Button
            variant="outline"
            onClick={() => {
              setHistory(!history)
              setOffset(0)
            }}
          >
            {history ? "仅看活动告警" : "包含历史告警"}
          </Button>
          {device && (
            <Button
              variant="ghost"
              onClick={() => {
                setParams({})
                setOffset(0)
              }}
            >
              全部设备
            </Button>
          )}
        </div>
        {scope === "platform" && (
          <div className="flex flex-wrap gap-2 rounded-lg border bg-card p-3 text-sm">
            <span className="text-muted-foreground">
              按节点组策略判定。离线时暂停关联通知，恢复需连续两次有效证据。确认后停止重复提醒与超时升级。
            </span>
            {can("collection:alert-policy") && (
              <Link className="text-primary underline" to="/collection/alert-policy">
                查看告警策略与维护日历
              </Link>
            )}
          </div>
        )}
        {query.error ? (
          <p role="alert">{getErrorMessage(query.error)}</p>
        ) : (
          <DataTable
            columns={columns}
            data={query.data?.items ?? []}
            loading={query.isLoading}
            onRefresh={() => void query.refetch()}
          />
        )}
        <Pager offset={offset} more={query.data?.more} set={setOffset} />
        {id && <Detail id={id} key={id} />}
      </div>
    </div>
  )
}
