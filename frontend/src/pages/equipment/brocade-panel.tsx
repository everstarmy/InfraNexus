import { useEffect, useMemo, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { portsKey } from "@/pages/assets/device-ports"
import { devicePorts } from "@/services/device-ports"
import { matchedPort } from "./matched-port"
import { Link } from "react-router-dom"
import { Crosshair, PanelsTopLeft, PanelTop } from "lucide-react"
import { getSpecHighlightTokens } from "@/components/receiving/receiving-meta"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { cn } from "@/lib/utils"
import { useAuth } from "@/stores/auth-context"
import { type BrocadeModel, panelSummary } from "@/lib/brocade-models"
import {
  buildPanel,
  linkStatuses,
  physicalState,
  type Cage,
  type Face,
  type Installed,
} from "./brocade"
import type { Device } from "./equipment-data"
import { PortLedger } from "./san-trace"
import { attributeLabel } from "./san-editor"
import { PanelEvidence, PortReadings, probeFailed } from "./brocade-readings"
import "./brocade.css"

function status(cell: Cage) {
  if (cell.modules.length > 1) return "conflict"
  if (cell.modules.length) return "registered"
  if (cell.observations.length) return "observed"
  return "unknown"
}

function lights(cell: Cage, view: string): (keyof typeof linkLabels)[] {
  if (view === "links") return linkStatuses(cell)
  const registration = status(cell)
  return cell.ports.map(() => registration)
}

const linkLabels = {
  registered: "已关联光模块",
  observed: "仅端口记录",
  online: "在线 · Online",
  offline: "离线 · Offline",
  no_module: "未插模块 · No_Module",
  inactive: "无光、禁用或故障",
  conflict: "同一端口来源不一致",
  unknown: "状态未知",
}

function label(cell: Cage) {
  return cell.ports.length === 4 ? cell.ports[0] + "–" + cell.ports[3] : cell.ports.join("·")
}

function Director({
  view,
  faces,
  selected,
  vertical,
  onSelect,
}: {
  view: string
  faces: Face[]
  selected: Face
  vertical: boolean
  onSelect: (face: Face) => void
}) {
  return (
    <div className="fc-chassis fc-scroll">
      <div className="fc-director" data-vertical={vertical}>
        {faces.map((face) => {
          const title = face.conflict ? "需核对" : (face.blade ?? face.label)
          return (
            <button
              key={face.slot}
              type="button"
              className="fc-blade"
              data-role={face.role}
              aria-label={`槽位 ${face.slot} · ${title}`}
              aria-pressed={selected === face}
              onClick={() => onSelect(face)}
            >
              <b>{face.slot}</b>
              <strong>{title}</strong>
              {face.rows.length ? (
                <span className="fc-mini" aria-hidden="true">
                  {face.rows.map((row, i) => (
                    <span key={i}>
                      {row.flatMap((c) =>
                        lights(c, view).map((state, i) => (
                          <i key={c.ports[i]} data-status={state} />
                        )),
                      )}
                    </span>
                  ))}
                </span>
              ) : (
                <span className="fc-vent" />
              )}
              <span>
                {face.conflict
                  ? "!"
                  : face.role === "CP"
                    ? face.label
                    : face.blade
                      ? face.cages.filter((c) => c.modules.length).length +
                        " / " +
                        face.cages.length
                      : "未登记"}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function ComponentInfo({
  item,
  highlight,
  blade,
}: {
  item: Installed
  highlight?: boolean
  blade?: string
}) {
  const { can } = useAuth()
  const tokens = getSpecHighlightTokens(item.model?.spec, item.kind)
  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-md text-xs wrap-anywhere",
        highlight && "bg-primary/10 p-2",
      )}
    >
      {(!blade || blade !== item.model?.name) && (
        <strong>{item.model?.name || "型号未登记"}</strong>
      )}
      {!blade && <span className="font-mono">{item.slot || "位置未登记"}</span>}
      <span className="font-mono">SN · {item.row.part.serial_number || "待补录"}</span>
      {tokens.length > 0 && <span className="text-muted-foreground">{tokens.join(" · ")}</span>}
      {can("assets:components:read") ? (
        <Link
          className="font-mono text-primary hover:underline"
          to={"/assets/components/" + item.row.part.id}
        >
          {item.row.part.internal_code} ↗
        </Link>
      ) : (
        <span className="font-mono">{item.row.part.internal_code}</span>
      )}
    </div>
  )
}

function PortDetails({
  device,
  cell,
  face,
  port,
  onSelect,
  panel,
  target,
}: {
  device: Device
  cell: Cage
  face: Face
  port: number
  onSelect: (port: number) => void
  panel: ReturnType<typeof buildPanel>
  target: string
}) {
  const { can } = useAuth()
  const ports = useQuery({
    queryKey: portsKey(device.id),
    queryFn: async ({ signal }) => (await devicePorts.list(device.id, signal)).data,
    enabled: can("assets:devices:read"),
    retry: false,
  })
  const instance = matchedPort(ports.data, face, cell)
  return (
    <div
      aria-live="polite"
      className="grid grid-cols-12 gap-3 rounded-lg border bg-muted/25 p-3 text-xs"
    >
      <div className="col-span-12 space-y-2 md:col-span-5">
        <h3 className="font-semibold">
          {cell.media === "ICL"
            ? "ICL · QSFP"
            : cell.media === "QSFP"
              ? "QSFP " + cell.index
              : cell.media}{" "}
          {cell.media === "SFP-DD" && face.slot !== 0 && " · DD " + cell.index} · 光模块
        </h3>
        {instance && (
          <Link
            className="inline-flex text-primary hover:underline"
            to={"/assets/ports/" + instance.id}
          >
            查看端口详情 · {instance.port_name}
          </Link>
        )}
        {!cell.modules.length && (
          <p className="text-muted-foreground">未关联光模块，实际在位情况待核对</p>
        )}
        {cell.modules.length > 1 && (
          <p className="text-destructive">同一物理插位关联了多条记录，请核对。</p>
        )}
        {cell.modules.map((item) => (
          <ComponentInfo key={item.row.id} item={item} highlight={item.row.part.id === target} />
        ))}
      </div>
      <div className="col-span-12 space-y-2 md:col-span-7 md:border-l md:pl-3">
        {cell.ports.map((p, i) => {
          const address =
            (cell.media === "ICL" ? "QSFP " : face.slot ? "Slot/Port " : "Port ") +
            (face.slot ? face.slot + "/" : "") +
            p
          const indexes = Array.from(cell.indexes.get(p) ?? [])
          const readings = cell.observations.filter((row) => row.port === p)
          return (
            <div key={p} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 wrap-anywhere">
              {cell.ports.length > 1 ? (
                <>
                  <button
                    type="button"
                    aria-pressed={port === p}
                    onClick={() => onSelect(p)}
                    className={cn(
                      "rounded-md px-1.5 py-1 font-mono text-sm font-semibold hover:bg-muted focus-visible:outline-primary",
                      port === p && "bg-primary/10 text-primary",
                    )}
                  >
                    {address}
                  </button>
                  <span className="text-muted-foreground">
                    通道 {cell.ports.length === 2 ? "AB"[i] : i}
                  </span>
                </>
              ) : (
                <strong className="font-mono text-sm text-primary">{address}</strong>
              )}
              {cell.media !== "ICL" && (
                <span className="font-mono font-medium">Index {indexes.join(" / ") || "—"}</span>
              )}
              {indexes.some((index) => panel.findIndex(index) === "conflict") && (
                <span className="text-destructive">Index 冲突</span>
              )}
              {linkStatuses(cell)[i] === "conflict" && (
                <span className="text-destructive">台账与快照冲突，请核对</span>
              )}
              {!readings.length && <span className="text-muted-foreground">未登记</span>}
              {readings.map(({ observation: o }, i) => (
                <span key={i} className="text-muted-foreground">
                  {[
                    device.san?.objects.includes(o) ? "手工" : "快照",
                    o.context,
                    o.fid ? "FID " + o.fid : "",
                    ...Object.entries(o.attributes ?? {})
                      .filter(
                        ([k]) =>
                          !/^(index|port_index|slot|port|slot_port|slot\/port|blade_model)$/i.test(
                            k,
                          ),
                      )
                      .map(
                        ([k, v]) =>
                          attributeLabel(k) +
                          " " +
                          (k === "pod-license-status"
                            ? v === "true"
                              ? "已授权"
                              : v === "false"
                                ? "未授权"
                                : "未知"
                            : v),
                      ),
                  ]
                    .filter(Boolean)
                    .join(" · ") || "已有记录"}
                </span>
              ))}
            </div>
          )
        })}
      </div>
      {cell.media !== "ICL" && <PortReadings device={device} slot={face.slot} port={port} />}
      {cell.media !== "ICL" && (
        <PortLedger
          device={device}
          address={(face.slot ? face.slot + "/" : "") + port}
          records={cell.observations.filter((r) => r.port === port).map((r) => r.observation)}
          index={
            cell.indexes.get(port)?.size === 1
              ? Array.from(cell.indexes.get(port) ?? [])[0]
              : undefined
          }
        />
      )}
    </div>
  )
}

function firstPort(face: Face) {
  const cage =
    face.cages.find((c) => c.modules.length) ?? face.cages.find((c) => c.observations.length)
  return cage?.ports[0] ?? 0
}

export function BrocadePanel({
  model,
  device,
  items,
  target,
}: {
  model: BrocadeModel
  device: Device
  items: Installed[]
  target: string
}) {
  const observations = useMemo(
    () => [...(device.san?.objects ?? []), ...(device.observation?.logical_config ?? [])],
    [device.san, device.observation],
  )
  const panel = useMemo(() => buildPanel(model, items, observations), [model, items, observations])
  const { faces, fixed, remaining } = panel
  const matches = (item: Installed) => item.row.part.id === target
  const scanned = useMemo(
    () =>
      target
        ? faces.find(
            (f) =>
              f.cards.some((item) => item.row.part.id === target) ||
              f.cages.some((c) => c.modules.some((item) => item.row.part.id === target)),
          )
        : undefined,
    [faces, target],
  )
  const initial =
    scanned ??
    faces.find((f) => f.role === "FC" && f.blade) ??
    faces.find((f) => f.role === "FC") ??
    faces[0]
  const [selection, setSelection] = useState<{
    slot: number
    port: number
    source: "click" | "search" | "blade"
  }>()
  const face = faces.find((f) => f.slot === selection?.slot) ?? initial
  const scannedModule = scanned?.cages.flatMap((c) => c.modules).find(matches)
  const port =
    selection?.port ??
    panel.locate(scannedModule?.slot?.split("#")[0] ?? "")?.port ??
    firstPort(face)
  const cell = face.cages.find((c) => c.ports.includes(port))
  const [chosenView, setView] = useState<string>()
  const view =
    chosenView ??
    (observations.some((r) => r.kind === "port" && physicalState(r.attributes))
      ? "links"
      : "modules")
  const [blink, setBlink] = useState(true)
  const [mode, setMode] = useState("port")
  const [value, setValue] = useState("")
  const [error, setError] = useState("")
  const scroll = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const extraRef = useRef<HTMLDetailsElement>(null)
  const extraTarget = !!target && remaining.some(matches)
  const vertical = model === "X7-8"
  useEffect(() => {
    const container = scroll.current
    const active = container?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (active && container && selection?.source !== "click") {
      const rect = active.getBoundingClientRect()
      container.scrollLeft +=
        rect.left -
        container.getBoundingClientRect().left +
        (rect.width - container.clientWidth) / 2
    }
    const blade = panelRef.current?.querySelector<HTMLElement>('.fc-blade[aria-pressed="true"]')
    const rail = blade?.parentElement?.parentElement
    if (rail && blade && vertical && selection?.source !== "click")
      rail.scrollLeft +=
        blade.getBoundingClientRect().left -
        rail.getBoundingClientRect().left +
        (blade.offsetWidth - rail.clientWidth) / 2
    if (selection?.source === "search" && active) {
      active.scrollIntoView({ block: "center", inline: "nearest" })
    } else if (target && !selection) {
      const anchor = scanned?.cards.some((item) => item.row.part.id === target)
        ? blade
        : extraTarget
          ? extraRef.current?.querySelector("[data-target]")
          : (active ?? blade ?? panelRef.current)
      anchor?.scrollIntoView({ block: "center", inline: "nearest" })
    }
  }, [target, selection, extraTarget, cell, face, vertical, scanned])
  function select(slot: number, port: number, source: "click" | "search" | "blade" = "click") {
    setSelection({ slot, port, source })
    if (source !== "search") setValue("")
    setError("")
  }
  function locate() {
    const result =
      mode === "port"
        ? panel.locate(value)
        : /^\d{1,6}$/.test(value.trim())
          ? mode === "default"
            ? panel.findDefaultIndex(Number(value))
            : panel.findIndex(Number(value))
          : undefined
    if (result === "conflict") return setError("Index 对应多条冲突记录，请按端口定位。")
    if (!result)
      return setError(
        mode !== "port"
          ? "没有对应的 " +
              (mode === "default" ? "Default Index" : "Index") +
              " 记录，请核对台账或采集快照。"
          : fixed
            ? "端口号超出范围或格式不正确。"
            : "未找到端口，请核对槽位、刀片型号与端口号。",
      )
    select(result.slot, result.port, "search")
  }
  return (
    <section
      ref={panelRef}
      aria-label="端口与光模块"
      data-view={view}
      data-blink={view === "links" && blink && !probeFailed(device)}
      className="min-w-0 space-y-3 rounded-xl border bg-card p-3 shadow-2xs sm:p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            <PanelsTopLeft className="size-4 text-primary" />
            Brocade {model} · 端口面
            {device.model_name?.toUpperCase() !== model &&
              device.model_name?.toUpperCase() !== "BROCADE " + model && (
                <span className="text-xs font-normal text-muted-foreground wrap-anywhere">
                  {device.model_name} · {device.brocade_model ? "型号库指定" : "自动匹配"}
                </span>
              )}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">{panelSummary(model)}</p>
        </div>
        <form
          className="flex min-w-0 items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            locate()
          }}
        >
          <Select
            items={[
              { value: "port", label: fixed ? "端口" : "Slot/Port" },
              { value: "index", label: "Index" },
              ...(observations.some(
                (o) => o.kind === "port" && o.attributes?.["default-index"] != null,
              )
                ? [{ value: "default", label: "Default Index" }]
                : []),
            ]}
            value={mode}
            onValueChange={(next) => {
              if (!next) return
              setMode(next)
              setValue("")
              setError("")
            }}
          >
            <SelectTrigger aria-label="定位方式" className="shrink-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="port">{fixed ? "端口" : "Slot/Port"}</SelectItem>
              <SelectItem value="index">Index</SelectItem>
              {observations.some(
                (o) => o.kind === "port" && o.attributes?.["default-index"] != null,
              ) && <SelectItem value="default">Default Index</SelectItem>}
            </SelectContent>
          </Select>
          <Input
            aria-label="端口定位值"
            className="h-8 min-w-0 sm:max-w-32"
            placeholder={mode !== "port" ? "如 108" : fixed ? "如 12" : "如 3/12"}
            value={value}
            onChange={(e) => {
              setValue(e.target.value)
              setError("")
            }}
          />
          <Button type="submit" variant="outline">
            <Crosshair />
            定位
          </Button>
        </form>
      </div>
      <PanelEvidence device={device} />
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {target && !scanned && !extraTarget && (
        <p role="status" className="text-xs text-destructive">
          该组件已不在本机，以下展示当前装机记录。
        </p>
      )}
      {!fixed && (
        <>
          <Director
            view={view}
            faces={faces}
            selected={face}
            vertical={vertical}
            onSelect={(f) => select(f.slot, firstPort(f), "blade")}
          />
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <PanelTop className="size-4 text-primary" />
            <strong>
              槽位 {face.slot} · {face.blade ?? face.label}
            </strong>
            {face.reported && <span>来自端口记录</span>}
            {face.conflict ? (
              <span className="text-destructive">刀片记录冲突，请核对槽位和型号。</span>
            ) : (
              !face.blade && (
                <span className="text-muted-foreground">
                  {face.role === "FC"
                    ? "请核对业务刀片型号，登记槽位 SLOT-" + face.slot + " 后可查看端口。"
                    : "槽位示意 · 刀片型号待确认"}
                </span>
              )
            )}
            {face.cards.map((card) => (
              <ComponentInfo key={card.row.id} item={card} blade={face.blade} />
            ))}
          </div>
        </>
      )}
      {!!face.rows.length && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
            <Select
              items={{ modules: "光模块登记", links: "端口状态" }}
              value={view}
              onValueChange={(next) => next && setView(next)}
            >
              <SelectTrigger size="sm" aria-label="面板着色" className="min-w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="modules">光模块登记</SelectItem>
                <SelectItem value="links">端口状态</SelectItem>
              </SelectContent>
            </Select>
            {view === "links" ? (
              <>
                <span>
                  <i className="fc-key bg-success" />
                  在线
                </span>
                <span>
                  <i className="fc-key bg-destructive" />
                  离线
                </span>
                <span>
                  <i className="fc-key bg-muted-foreground/70" />
                  未插模块
                </span>
                <span>
                  <i className="fc-key bg-warning" />
                  无光、禁用或故障
                </span>
                <span>
                  <i className="fc-key bg-chart-2" />
                  同一端口来源不一致
                </span>
                <span>
                  <i className="fc-key border border-muted-foreground" />
                  未知
                </span>
                <label className="ml-auto flex cursor-pointer items-center gap-2 motion-reduce:hidden">
                  <Switch
                    size="sm"
                    disabled={probeFailed(device)}
                    checked={blink && !probeFailed(device)}
                    onCheckedChange={setBlink}
                    aria-label="在线闪烁"
                  />
                  在线闪烁
                </label>
              </>
            ) : (
              <>
                <span className="font-medium text-foreground">
                  {face.cages.filter((c) => c.modules.length).length} / {face.cages.length}{" "}
                  个插位已关联
                </span>
                <span>
                  <i className="fc-key bg-success" />
                  已关联光模块
                </span>
                <span>
                  <i className="fc-key bg-chart-2" />
                  仅端口记录
                </span>
                <span>
                  <i className="fc-key bg-muted-foreground/50" />
                  无记录
                </span>
                {face.cages.some((c) => c.modules.length > 1) && (
                  <span>
                    <i className="fc-key bg-warning" />
                    需核对
                  </span>
                )}
              </>
            )}
            {vertical && <span>刀片放大图 · 向左旋转 90°</span>}
            {face.blade === "SX6" && <span>仅展示 FC 接口</span>}
          </div>
          <div ref={scroll} className="fc-chassis fc-scroll">
            <div className="fc-strip" data-fixed={fixed}>
              {fixed && (
                <div className="fc-management" aria-hidden="true">
                  <span>MGMT</span>
                  <i />
                  <i />
                  <span>USB</span>
                </div>
              )}
              <div className="fc-rows">
                {face.rows.map((row, i) => (
                  <div key={i} className="fc-row">
                    {row.map((c) => {
                      const name = (face.slot ? face.slot + "/" : "") + label(c)
                      const states = lights(c, view)
                      const multi = c.ports.length > 1
                      const description =
                        multi && view === "links"
                          ? states
                              .map((state, i) => c.ports[i] + " " + linkLabels[state])
                              .join(" / ")
                          : linkLabels[states[0]]
                      return (
                        <button
                          type="button"
                          key={c.ports[0]}
                          data-status={multi ? "multi" : states[0]}
                          aria-description={description}
                          data-media={c.media}
                          aria-pressed={cell === c}
                          aria-label={c.media + " " + name}
                          title={
                            c.media +
                            " " +
                            name +
                            (description ? " · " + description : "") +
                            " · " +
                            (c.modules
                              .map((m) => m.row.part.serial_number || m.row.part.internal_code)
                              .join("、") || "未关联光模块")
                          }
                          onClick={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect()
                            const fraction = (e.clientX - rect.left) / rect.width
                            const channel = e.detail ? Math.ceil(fraction * c.ports.length) - 1 : 0
                            select(face.slot, c.ports[channel] ?? c.ports[0])
                          }}
                          onKeyDown={(e) => {
                            if (!multi || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return
                            e.preventDefault()
                            const step = e.key === "ArrowRight" ? 1 : -1
                            const next = cell === c ? c.ports.indexOf(port) + step : 0
                            select(face.slot, c.ports[(next + c.ports.length) % c.ports.length])
                          }}
                          className="fc-cage"
                        >
                          <span>
                            {c.media === "QSFP" && fixed && <small>Q{c.index} · </small>}
                            {label(c)}
                          </span>
                          <span className="fc-jack" aria-hidden="true">
                            {states.map((state, i) => (
                              <span
                                className="fc-channel"
                                key={c.ports[i]}
                                title={
                                  multi
                                    ? "Port " + c.ports[i] + " · " + linkLabels[state]
                                    : undefined
                                }
                              >
                                <i
                                  className="fc-led"
                                  data-port={c.ports[i]}
                                  data-status={state}
                                  data-selected={
                                    (multi && cell === c && port === c.ports[i]) || undefined
                                  }
                                />
                              </span>
                            ))}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap justify-between gap-1 text-xs text-muted-foreground">
            <span>
              {face.cages.some((c) => c.media === "SFP-DD")
                ? "SFP-DD 左右灯分别对应 A、B 通道，点击对应一侧查看端口。"
                : face.cages.some((c) => c.media === "QSFP")
                  ? "QSFP 四灯从左到右对应连续的 4 个 FC 端口，点击灯位查看详情。"
                  : ""}
              {view === "links" ? "按已记录状态着色，非实时读数。" : "登记情况不代表链路状态。"}
            </span>
            <span className="xl:hidden">可左右滑动查看端口</span>
          </div>
          {cell && (
            <PortDetails
              device={device}
              onSelect={(p) => select(face.slot, p)}
              panel={panel}
              cell={cell}
              face={face}
              port={port}
              target={target}
            />
          )}
        </>
      )}
      {!!remaining.length && (
        <details ref={extraRef} open={extraTarget} className="border-t pt-2 text-xs">
          <summary className="cursor-pointer py-1 text-muted-foreground">
            其他组件与未定位记录 · {remaining.length} 件
          </summary>
          <div className="mt-2 max-h-[30dvh] space-y-3 overflow-auto">
            {remaining.map((item) => (
              <div key={item.row.id} data-target={matches(item) || undefined}>
                <ComponentInfo item={item} highlight={matches(item)} />
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  )
}
