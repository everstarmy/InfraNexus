import { useEffect, useMemo, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { Crosshair, PanelsTopLeft, PanelTop } from "lucide-react"
import { getSpecHighlightTokens } from "@/components/receiving/receiving-meta"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { cn } from "@/lib/utils"
import { useAuth } from "@/stores/auth-context"
import { type BrocadeModel, panelSummary } from "@/lib/brocade-models"
import { buildPanel, type Cage, type Face, type Installed } from "./brocade"
import type { Device } from "./equipment-data"
import { PortLedger } from "./san-trace"
import { attributeLabel } from "./san-editor"
import "./brocade.css"

function PortMark({ qsfp }: { qsfp?: number }) {
  return (
    <span className="fc-jack" aria-hidden="true">
      {qsfp !== undefined ? (
        <small>Q{qsfp}</small>
      ) : (
        <>
          <i />
          <i />
        </>
      )}
    </span>
  )
}

function status(cell: Cage) {
  if (cell.modules.length > 1) return "conflict"
  if (cell.modules.length) return "registered"
  if (cell.observations.length) return "observed"
  return "unknown"
}

// A shared cage can contain divergent channel states or records from both sources.
function linkStatus(cell: Cage) {
  const states = new Set(
    cell.ports.flatMap((p) => {
      const records = cell.observations.filter((r) => r.port === p)
      if (!records.length) return ["unknown"]
      return records.map(({ observation: o }) =>
        (
          o.attributes?.state ||
          o.attributes?.State ||
          o.attributes?.["状态"] ||
          "unknown"
        ).toLowerCase(),
      )
    }),
  )
  if (states.size !== 1) return "conflict"
  const [state] = states
  if (state === "online") return "online"
  if (["offline", "faulty", "no_light", "disabled"].includes(state)) return "inactive"
  return "unknown"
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
                      {row.map((c) => (
                        <i
                          key={c.ports[0]}
                          data-status={view === "links" ? linkStatus(c) : status(c)}
                        />
                      ))}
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
                      .map(([k, v]) => attributeLabel(k) + " " + v),
                  ]
                    .filter(Boolean)
                    .join(" · ") || "已有记录"}
                </span>
              ))}
            </div>
          )
        })}
      </div>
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
  const [view, setView] = useState("modules")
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
          ? panel.findIndex(Number(value))
          : undefined
    if (result === "conflict") return setError("Index 对应多条冲突记录，请按端口定位。")
    if (!result)
      return setError(
        mode === "index"
          ? "没有对应的 Index 记录，请核对台账或采集快照。"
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
          <NativeSelect
            aria-label="定位方式"
            value={mode}
            onChange={(e) => {
              setMode(e.target.value)
              setValue("")
              setError("")
            }}
            className="shrink-0"
          >
            <NativeSelectOption value="port">{fixed ? "端口" : "Slot/Port"}</NativeSelectOption>
            <NativeSelectOption value="index">Index</NativeSelectOption>
          </NativeSelect>
          <Input
            aria-label="端口定位值"
            className="h-8 min-w-0 sm:max-w-32"
            placeholder={mode === "index" ? "如 108" : fixed ? "如 12" : "如 3/12"}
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
            <NativeSelect
              size="sm"
              aria-label="面板着色"
              value={view}
              onChange={(e) => setView(e.target.value)}
            >
              <NativeSelectOption value="modules">光模块登记</NativeSelectOption>
              <NativeSelectOption value="links">端口状态</NativeSelectOption>
            </NativeSelect>
            {view === "links" ? (
              <>
                <span>
                  <i className="fc-key bg-success" />
                  Online
                </span>
                <span>
                  <i className="fc-key bg-destructive" />
                  离线、禁用或故障
                </span>
                <span>
                  <i className="fc-key bg-warning" />
                  通道或来源不一致
                </span>
                <span>
                  <i className="fc-key bg-muted-foreground/50" />
                  未知
                </span>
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
                      return (
                        <button
                          type="button"
                          key={c.ports[0]}
                          data-status={view === "links" ? linkStatus(c) : status(c)}
                          data-media={c.media}
                          aria-pressed={cell === c}
                          aria-label={c.media + " " + name}
                          title={
                            c.media +
                            " " +
                            name +
                            " · " +
                            (c.modules
                              .map((m) => m.row.part.serial_number || m.row.part.internal_code)
                              .join("、") || "未关联光模块")
                          }
                          onClick={() => select(face.slot, c.ports[0])}
                          className="fc-cage"
                        >
                          <span>{label(c)}</span>
                          <PortMark qsfp={c.media === "QSFP" && fixed ? c.index : undefined} />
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
                ? "SFP-DD 的两个端口共用一个插位。"
                : face.cages.some((c) => c.media === "QSFP")
                  ? "每个 QSFP 插位对应 4 个 FC 端口。"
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
