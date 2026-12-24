import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Route } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { getErrorMessage } from "@/lib/api-error"
import { getTrace, type CabTrace, type TraceSource } from "@/services/cabling"

const stops = {
  device: "设备端口",
  open: "未插接",
  unknown: "映射未知",
  loop: "发现环路",
  limit: "超过追踪上限",
  inconsistent: "通道不一致",
}
const names = { device: "设备", front: "前侧", rear: "后侧", end: "插头" }
const via = { plug: "插接", straight: "直通", reverse: "反序", copper: "铜缆", "": "起点" }

export function TraceButton(source: TraceSource) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Route />
        {source.at ? "插接时路径" : "追踪线路"}
      </Button>
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>线路追踪</DialogTitle>
              <DialogDescription>沿物理通道向两端追踪。连接状态以登记记录为准。</DialogDescription>
            </DialogHeader>
            <TracePanel {...source} />
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
// Each edge belongs to its destination. Reassign it when rendering the same snapshot backwards.
function reversedPath(data: CabTrace): CabTrace {
  const hops = data.hops
    .map((node, index) => {
      const edge = data.hops[index + 1]
      return {
        ...node,
        via: edge?.via ?? "",
        reference: edge?.reference ?? "",
        core: edge?.core ?? 0,
      }
    })
    .reverse()
  return { ...data, hops, left: data.right, right: data.left }
}

function TracePanel({ kind, id, at }: TraceSource) {
  const [lane, setLane] = useState(1)
  const [stamp, setStamp] = useState(at)
  const [date, setDate] = useState("")
  const source = { kind, id, at: stamp }
  const query = useQuery({
    queryKey: ["cabling", "trace", source, lane],
    queryFn: ({ signal }) => getTrace(source, lane, signal),
    retry: false,
    refetchOnWindowFocus: false,
  })
  const [reverse, setReverse] = useState(false)
  const data = reverse && query.data ? reversedPath(query.data) : query.data
  function choose(value?: string) {
    setLane(1)
    setStamp(value)
  }
  return (
    <>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          choose(new Date(date).toISOString())
        }}
      >
        <label className="grid min-w-0 gap-1 text-xs">
          历史时间（本地）
          <Input
            type="datetime-local"
            step="0.001"
            required
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <Button type="submit" variant="outline">
          回查
        </Button>
        <Button
          type="button"
          onClick={() => {
            setDate("")
            if (stamp) choose()
            else void query.refetch()
          }}
        >
          查看当前
        </Button>
        {at && (
          <Button type="button" variant="ghost" onClick={() => choose(at)}>
            插接时刻
          </Button>
        )}
      </form>
      {query.isFetching && <p role="status">正在追踪…</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-destructive">
          {getErrorMessage(query.error, "无法查询该时刻的路径")}
        </p>
      )}
      {data && !query.isError && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-1">
              <strong className="text-sm">
                {data.left === "device" && data.right === "device"
                  ? "两端已连接"
                  : stops[data.left] + " · " + stops[data.right]}{" "}
                · {data.hops.length} 个节点
              </strong>
              <p className="text-xs text-muted-foreground">
                {stamp ? "历史" : "当前"} · {new Date(data.as_of).toLocaleString()} ·{" "}
                <span title={data.version}>版本 {data.version.slice(0, 12)}</span>
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              aria-pressed={reverse}
              onClick={() => setReverse(!reverse)}
            >
              反向查看
            </Button>
            <Select
              value={String(lane)}
              items={Array.from({ length: data.width }, (_, i) => ({
                value: String(i + 1),
                label: `通道 ${i + 1}`,
              }))}
              onValueChange={(next) => {
                if (next) setLane(Number(next))
              }}
            >
              <SelectTrigger aria-label="起查通道" className="min-w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Array.from({ length: data.width }, (_, i) => (
                  <SelectItem key={i} value={String(i + 1)}>
                    通道 {i + 1}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">核对时间和完整版本号</summary>
            <p className="mt-2 break-all font-mono select-all">{data.as_of}</p>
            <p className="break-all font-mono select-all">{data.version}</p>
          </details>
          <ol className="space-y-1 border-l pl-3 text-sm">
            {data.hops.map((h, i) => (
              <li key={i} className="relative">
                <p className="py-1 text-xs text-muted-foreground">
                  {i === 0 ? stops[data.left] : via[h.via]}
                  {h.core > 0 && " · 第 " + h.core + " 芯"}
                </p>
                <div
                  className={
                    "flex items-center gap-2 rounded-md border p-2 " +
                    (h.id === id ||
                    (kind === "device" && i === (reverse ? data.hops.length - 1 : 0))
                      ? "border-primary bg-muted"
                      : "")
                  }
                >
                  <Badge variant="secondary">{names[h.kind]}</Badge>
                  <span className="min-w-0 flex-1 break-all font-mono">{h.label}</span>
                  <span className="text-xs">通道 {h.lane}</span>
                </div>
              </li>
            ))}
            <li className="pt-1 text-xs text-muted-foreground">{stops[data.right]}</li>
          </ol>
        </>
      )}
    </>
  )
}
