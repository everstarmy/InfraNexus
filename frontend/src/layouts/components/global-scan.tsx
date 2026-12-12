import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { ArrowLeft, Keyboard, ScanLine, Search } from "lucide-react"
import { BarcodeScannerPanel } from "@/components/barcode-scanner"
import {
  ComponentTrace,
  DeviceTraceLinks,
  TraceLink,
} from "@/components/receiving/asset-trace-links"
import { AssetStatusBadge, labelDeviceCategory } from "@/components/receiving/receiving-meta"
import { parseTraceLabel } from "@/components/receiving/trace-label"
import { Button } from "@/components/ui/button"
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { tracePermissions, type TraceKind, type TraceLabel } from "@/lib/asset-label"
import { lookupTrace, type TraceMatch } from "@/services/asset-trace"
import { useAuth } from "@/stores/auth-context"

const names: Record<TraceKind, string> = {
  device: "设备资产",
  component: "组件资产",
  order: "采购订单",
  receipt: "验收单",
  work: "工单",
}

function identity(match: TraceMatch) {
  switch (match.kind) {
    case "device":
      return [match.record.model_name, "SN " + match.record.serial_number, match.record.asset_code]
    case "component":
      return [
        match.record.serial_number ? "SN " + match.record.serial_number : "序列号待补录",
        match.record.internal_code,
      ]
    case "order":
      return [match.record.name, match.record.number]
    case "receipt":
      return [match.record.number]
    case "work":
      return [match.record.title, match.record.number]
  }
}

function Result({ match }: { match: TraceMatch }) {
  const { can } = useAuth()
  return (
    <section className="space-y-3 text-sm wrap-anywhere" aria-label="扫码追溯结果">
      <div className="space-y-1 rounded-xl bg-muted/50 p-3">
        <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-primary">
          {names[match.kind]}
          {match.kind === "device" && (
            <>
              <span>{labelDeviceCategory(match.record.category)}</span>
              <AssetStatusBadge state={match.record.lifecycle_state} />
            </>
          )}
          {match.kind === "component" && <AssetStatusBadge state={match.record.quality_state} />}
          {(match.kind === "order" || match.kind === "receipt") && (
            <AssetStatusBadge state={match.record.state} />
          )}
        </div>
        {identity(match).map((value, index) => (
          <p key={index} className={index === 0 ? "font-semibold" : "font-mono text-xs"}>
            {value}
          </p>
        ))}
        {match.kind === "device" && (
          <p className="text-xs text-muted-foreground">
            {match.record.location_path || "位置未登记"}
          </p>
        )}
      </div>
      {match.kind === "device" && <DeviceTraceLinks device={match.record} />}
      {match.kind === "component" && (
        <>
          <ComponentTrace part={match.record} />
          <TraceLink to={`/assets/components/${match.record.id}`}>组件详情</TraceLink>
        </>
      )}
      {match.kind === "receipt" && (
        <>
          <p className="text-xs">
            共 {match.record.device_count} 台设备 · {match.record.component_count} 件组件
          </p>
          <div className="flex flex-wrap gap-2">
            <TraceLink to={`/receipts/${match.record.id}`}>验收详情</TraceLink>
            {can("arrival-orders:read") && (
              <TraceLink to={`/arrival-orders/${match.record.purchase_batch_id}`}>
                采购订单
              </TraceLink>
            )}
            {match.record.state === "completed" && (
              <>
                {can("assets:devices:read") && (
                  <TraceLink
                    to={`/assets/devices?receipt_number=${encodeURIComponent(match.record.number)}`}
                  >
                    本单设备
                  </TraceLink>
                )}
                {can("assets:components:read") && (
                  <TraceLink to={`/assets/components?source_receipt_id=${match.record.id}`}>
                    本单组件
                  </TraceLink>
                )}
              </>
            )}
          </div>
        </>
      )}
      {match.kind === "order" && (
        <>
          <p className="text-xs">
            计划 {match.record.planned_quantity} 台 · 已收 {match.record.accepted_quantity} 台 ·
            剩余 {match.record.remaining_quantity} 台
          </p>
          <TraceLink to={`/arrival-orders/${match.record.id}`}>采购订单详情</TraceLink>
        </>
      )}
      {match.kind === "work" && (
        <TraceLink to={`/work-orders/${match.record.id}`}>工单详情</TraceLink>
      )}
    </section>
  )
}

function Results({ label, allowed }: { label: TraceLabel; allowed: TraceKind[] }) {
  const [choice, setChoice] = useState("")
  const query = useQuery({
    queryKey: ["global-scan", label, allowed],
    queryFn: ({ signal }) => lookupTrace(label, allowed, signal),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
  if (query.isPending) return <p role="status">正在查询…</p>
  const { matches = [], failed = [], incomplete = [] } = query.data ?? {}
  const selected =
    matches.length === 1 ? matches[0] : matches.find((m) => m.kind + m.record.id === choice)
  return (
    <div className="space-y-3 text-sm">
      {!selected && "search" in label && (
        <p className="font-mono text-xs text-muted-foreground wrap-anywhere">{label.search}</p>
      )}
      {(query.isError || failed.length > 0) && (
        <p role="alert">
          {failed.map((k) => names[k]).join("、")}查询失败，请检查记录或权限。
          <Button variant="link" disabled={query.isFetching} onClick={() => void query.refetch()}>
            重试
          </Button>
        </p>
      )}
      {incomplete.length > 0 && (
        <p role="alert">
          {incomplete.map((k) => names[k]).join("、")}匹配范围过大，结果可能不完整，请改扫完整编码。
        </p>
      )}
      {!matches.length && !failed.length && !incomplete.length && !query.isError && (
        <p role="status">未找到精确匹配的记录，请核对标签或访问权限。</p>
      )}
      {matches.length > 1 &&
        (selected ? (
          <Button size="sm" variant="ghost" onClick={() => setChoice("")}>
            <ArrowLeft />
            返回 {matches.length} 条匹配记录
          </Button>
        ) : (
          <>
            <p>找到 {matches.length} 条匹配记录，请选择要追溯的对象。</p>
            {matches.map((m) => (
              <button
                key={m.kind + m.record.id}
                type="button"
                className="block w-full space-y-1 rounded-lg border p-3 text-left text-xs wrap-anywhere hover:border-primary focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => setChoice(m.kind + m.record.id)}
              >
                <span className="text-primary">{names[m.kind]}</span>
                <span className="block">{identity(m).join(" · ")}</span>
              </button>
            ))}
          </>
        ))}
      {selected && <Result match={selected} />}
    </div>
  )
}

export default function GlobalScan() {
  const { can } = useAuth()
  const allowed = (Object.keys(tracePermissions) as TraceKind[]).filter((k) =>
    can(tracePermissions[k]),
  )
  const [mode, setMode] = useState<"scan" | "manual" | "result">("scan")
  const [text, setText] = useState("")
  const [error, setError] = useState("")
  const parse = (raw: string) => parseTraceLabel(raw, window.location.origin)
  function validate(raw: string) {
    const label = parse(raw)
    if (!label) return "请使用资产编码、SN、单号或本站详情链接。"
    if ("kind" in label && !allowed.includes(label.kind)) return `没有${names[label.kind]}查看权限`
    if ("search" in label && !allowed.includes("device") && !allowed.includes("component")) {
      const key = label.search.toUpperCase()
      const kind = key.startsWith("ARR-")
        ? "order"
        : key.startsWith("RCV-")
          ? "receipt"
          : key.startsWith("WO-")
            ? "work"
            : null
      if (!kind || !allowed.includes(kind)) return "请扫描有权查看的单据编号或本站详情链接。"
    }
    return null
  }
  function search(value: string) {
    const message = validate(value)
    if (message) {
      setError(message)
      return
    }
    setText(value.trim())
    setError("")
    setMode("result")
  }
  const label = parse(text)
  return (
    <>
      <DialogHeader className="px-5 pt-5 pr-12 pb-3">
        <DialogTitle className="flex items-center gap-2">
          <ScanLine className="size-5 text-primary" />
          全局扫码查询
        </DialogTitle>
        <DialogDescription className={mode === "result" ? "sr-only" : "wrap-anywhere"}>
          {mode === "result"
            ? "在有权限的台账中精确查找"
            : "支持设备和组件的编码、序列号，以及采购单、验收单和工单编号。"}
        </DialogDescription>
      </DialogHeader>
      {mode === "scan" ? (
        <BarcodeScannerPanel
          validate={validate}
          onScan={search}
          footer={
            <Button variant="outline" onClick={() => setMode("manual")}>
              <Keyboard />
              手动输入
            </Button>
          }
        />
      ) : (
        <>
          <div className="min-h-0 overflow-y-auto px-5 py-3">
            {mode === "manual" ? (
              <form
                id="global-scan-form"
                className="space-y-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  search(text)
                }}
              >
                <Input
                  aria-label="编码、序列号或单号"
                  autoFocus
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="输入或粘贴编码、序列号或单号"
                  value={text}
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => {
                    setText(e.target.value)
                    setError("")
                  }}
                />
                {error && (
                  <p role="alert" className="text-xs text-destructive">
                    {error}
                  </p>
                )}
              </form>
            ) : (
              label && <Results label={label} allowed={allowed} />
            )}
          </div>
          <DialogFooter className="mx-0 mb-0 flex-row justify-end px-5 py-3">
            {mode === "result" && (
              <Button variant="outline" onClick={() => setMode("manual")}>
                <Keyboard />
                手动输入
              </Button>
            )}
            <Button
              variant={mode === "result" ? "default" : "outline"}
              onClick={() => {
                setError("")
                setMode("scan")
              }}
            >
              <ScanLine />
              继续扫码
            </Button>
            {mode === "manual" && (
              <Button type="submit" form="global-scan-form" disabled={!text.trim()}>
                <Search />
                查询
              </Button>
            )}
          </DialogFooter>
        </>
      )}
    </>
  )
}
