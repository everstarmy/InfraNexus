import { useState } from "react"
import { createPortal } from "react-dom"
import { useQuery } from "@tanstack/react-query"
import { BarcodeFormat, QRCodeWriter } from "@zxing/library"
import { Printer } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem as Option,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import { DataTable, type ColumnDef } from "@/components/data-table"
import { BarcodeScanButton } from "@/components/barcode-scanner/barcode-scan-button"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { availablePaths, cabList, type PathChoice } from "@/services/cabling"
import { downloadSheet } from "./sheets"
import { TraceButton } from "./trace"

type Item = { id: string; label: string; code: string; connector: string; status: string }
function checkTag(value: string) {
  return /^INX1:[EF]:[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value)
    ? null
    : "请扫描本系统的插头或端面标签"
}
function Tag({ item }: { item: Item }) {
  const m = new QRCodeWriter().encode(item.code, BarcodeFormat.QR_CODE, 1, 1, new Map())
  const size = m.getWidth()
  let path = ""
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) if (m.get(x, y)) path += "M" + x + " " + y + "h1v1h-1z"
  return (
    <div className="flex break-inside-avoid items-center gap-2 border p-2">
      <svg
        aria-label={item.code}
        role="img"
        viewBox={"0 0 " + size + " " + size}
        className="size-28 shrink-0"
        shapeRendering="crispEdges"
      >
        <rect width={size} height={size} fill="white" />
        <path d={path} fill="black" />
      </svg>
      <div className="min-w-0 space-y-2 break-all">
        <strong>{item.label}</strong>
        <p className="text-sm">{item.connector}</p>
        <p className="font-mono text-xs">{item.code}</p>
      </div>
    </div>
  )
}
function PrintTags({ items, close }: { items: Item[]; close: () => void }) {
  const tags = (
    <div className="grid grid-cols-12 gap-2">
      {items.map((item) => (
        <div className="col-span-12 print:col-span-6" key={item.id}>
          <Tag item={item} />
        </div>
      ))}
    </div>
  )
  return (
    <>
      <Dialog
        open
        onOpenChange={(v) => {
          if (!v) close()
        }}
      >
        <DialogContent className="max-h-[90svh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>标签预览</DialogTitle>
            <DialogDescription>共 {items.length} 张，打印后请扫描核对实物。</DialogDescription>
          </DialogHeader>
          <Button onClick={() => window.print()}>
            <Printer />
            打印标签
          </Button>
          {tags}
        </DialogContent>
      </Dialog>
      {createPortal(
        <div id="cabling-print" className="hidden print:block">
          <style>
            {
              "@media print {body > :not(#cabling-print){display:none!important}html,body{height:auto!important;overflow:visible!important}}"
            }
          </style>
          {tags}
        </div>,
        document.body,
      )}
    </>
  )
}
function Routes({ face, close }: { face: Item; close: () => void }) {
  const [dest, setDest] = useState("")
  const [media, setMedia] = useState("")
  const [channels, setChannels] = useState(1)
  const destination = useDebouncedValue(dest.trim(), 300)
  const [same, setSame] = useState(false)
  const params = {
    face_id: face.id,
    connector: same ? face.connector : "",
    media,
    channels,
    destination,
  }
  const query = useQuery({
    queryKey: ["cabling", "routes", params],
    queryFn: ({ signal }) => availablePaths(params, signal),
    retry: false,
  })
  const columns: ColumnDef<PathChoice>[] = [
    { accessorKey: "lane", header: "起始通道" },
    { accessorKey: "media", header: "介质" },
    { accessorKey: "destination", header: "到达位置" },
    {
      id: "result",
      header: "状态",
      accessorFn: (r) =>
        r.paths.every((p) => p.left === "device" && p.right === "device") ? "两端已接" : "待接跳线",
    },
    {
      id: "path",
      header: "明细",
      cell: ({ row }) => (
        <details>
          <summary className="cursor-pointer">逐跳查看</summary>
          {row.original.paths.map((p) => (
            <p key={p.version} className="my-2 max-w-sm whitespace-normal break-all">
              {(p.hops[0]?.id === face.id ? p.hops : [...p.hops].reverse())
                .map((h) => h.label + " #" + h.lane)
                .join(" → ")}
            </p>
          ))}
        </details>
      ),
    },
  ]
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <DialogContent className="max-h-[90svh] overflow-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>可用路径 · {face.label}</DialogTitle>
          <DialogDescription>
            沿已登记的物理连接检查空闲通道。候选结果不预占资源，现场仍需核对光功率和极性。
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="到达位置"
            className="max-w-xs"
            placeholder="对端机房、机柜、架号或设备"
            value={dest}
            onChange={(e) => setDest(e.target.value)}
          />
          <Select
            value={media || "__all__"}
            items={[
              { value: "__all__", label: "所有介质" },
              ...["OS2", "OM3", "OM4", "OM5", "CAT6", "CAT6A"].map((v) => ({ value: v, label: v })),
            ]}
            onValueChange={(next) => setMedia(!next || next === "__all__" ? "" : next)}
          >
            <SelectTrigger aria-label="介质" className="min-w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <Option value="__all__">所有介质</Option>
              {["OS2", "OM3", "OM4", "OM5", "CAT6", "CAT6A"].map((v) => (
                <Option key={v} value={v}>
                  {v}
                </Option>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={String(channels)}
            items={[1, 2, 4, 8, 12, 24].map((n) => ({ value: String(n), label: `${n} 通道` }))}
            onValueChange={(next) => {
              if (next) setChannels(Number(next))
            }}
          >
            <SelectTrigger aria-label="通道数" className="min-w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[1, 2, 4, 8, 12, 24].map((n) => (
                <Option key={n} value={String(n)}>
                  {n} 通道
                </Option>
              ))}
            </SelectContent>
          </Select>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={same} onChange={(e) => setSame(e.target.checked)} />
            对端也是 {face.connector}
          </label>
        </div>
        <DataTable
          columns={columns}
          data={query.data ?? []}
          loading={query.isPending}
          error={query.error}
          onRetry={() => query.refetch()}
          onRefresh={() => query.refetch()}
          toolbarTitle="候选通道"
          emptyTitle="没有可用路径"
          emptyDescription="请检查两侧接线、端口状态、映射与工单预占，或调整筛选条件。"
        />
      </DialogContent>
    </Dialog>
  )
}
export function Labels() {
  const [kind, setKind] = useState<"faces" | "ends" | "locations">("faces")
  const [side, setSide] = useState("")
  const [available, setAvailable] = useState(false)
  const [connector, setConnector] = useState("")
  const [text, setText] = useState("")
  const [print, setPrint] = useState<Item[]>([])
  const [face, setFace] = useState<Item>()
  const [page, setPage] = useState({ pageIndex: 0, pageSize: 20 })
  const reset = () => setPage((p) => ({ ...p, pageIndex: 0 }))
  const term = useDebouncedValue(text.trim(), 250)
  const scan = checkTag(term) === null
  const params = {
    page: page.pageIndex + 1,
    page_size: page.pageSize,
    search: scan ? term.slice(7) : term,
    side: kind === "faces" ? side : "",
    connector: kind === "faces" ? connector : "",
    available: kind !== "locations" && available,
  }
  const query = useQuery({
    queryKey: ["cabling", "lookup", kind, params],
    queryFn: ({ signal }) => cabList(kind, params, signal),
  })
  const items: Item[] = (query.data?.items ?? []).map((r) => ({
    id: r.id,
    label: r.label,
    code: kind === "locations" ? r.id : "INX1:" + (kind === "ends" ? "E" : "F") + ":" + r.id,
    connector: "connector" in r ? r.connector : r.room_id ? "机柜" : "机房",
    status:
      "connector" in r
        ? ("face_label" in r ? r.face_label : r.end_label) || "未插接"
        : r.room_id || "—",
  }))
  function update(value: string) {
    setText(value)
    if (checkTag(value.trim()) === null) {
      setKind(value.trim().toUpperCase().startsWith("INX1:E:") ? "ends" : "faces")
      setSide("")
      setAvailable(false)
      setConnector("")
    }
    reset()
  }
  const columns: ColumnDef<Item>[] = [
    { accessorKey: "label", header: "资源" },
    { accessorKey: "connector", header: kind === "locations" ? "类型" : "接口" },
    { accessorKey: "status", header: kind === "locations" ? "所属机房 UUID" : "插接位置" },
    {
      accessorKey: "code",
      header: kind === "locations" ? "位置 UUID" : "标签编号",
      cell: ({ row }) => <span className="select-all font-mono text-xs">{row.original.code}</span>,
    },
    {
      id: "actions",
      header: "操作",
      cell: ({ row: { original: item } }) =>
        kind === "locations" ? null : (
          <div className="flex gap-1">
            <Button variant="outline" size="sm" onClick={() => setPrint([item])}>
              标签
            </Button>
            {kind === "faces" && (
              <Button variant="outline" size="sm" onClick={() => setFace(item)}>
                可用路径
              </Button>
            )}
            <TraceButton id={item.id} kind={kind === "faces" ? "face" : "end"} />
          </div>
        ),
    },
  ]
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3">
        <Select
          value={kind}
          items={{
            faces: "端口与端面",
            ends: "线缆插头",
            locations: "位置清单",
          }}
          onValueChange={(next) => {
            if (!next) return
            setKind(next as typeof kind)
            setText("")
            setAvailable(false)
            reset()
          }}
        >
          <SelectTrigger aria-label="查找对象" className="min-w-32">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <Option value="faces">端口与端面</Option>
            <Option value="ends">线缆插头</Option>
            <Option value="locations">位置清单</Option>
          </SelectContent>
        </Select>
        {kind === "faces" && (
          <>
            <Select
              value={side || "__all__"}
              items={{
                __all__: "全部端面",
                device: "设备端口",
                front: "配线架前侧",
                rear: "配线架后侧",
              }}
              onValueChange={(next) => {
                setSide(!next || next === "__all__" ? "" : next)
                reset()
              }}
            >
              <SelectTrigger aria-label="端面范围" className="min-w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <Option value="__all__">全部端面</Option>
                <Option value="device">设备端口</Option>
                <Option value="front">配线架前侧</Option>
                <Option value="rear">配线架后侧</Option>
              </SelectContent>
            </Select>
            <Select
              value={connector || "__all__"}
              items={[
                { value: "__all__", label: "全部接口" },
                ...["LC", "LC-DUPLEX", "SC", "MPO-8", "MPO-12", "MPO-24", "RJ45"].map((s) => ({
                  value: s,
                  label: s,
                })),
              ]}
              onValueChange={(next) => {
                setConnector(!next || next === "__all__" ? "" : next)
                reset()
              }}
            >
              <SelectTrigger aria-label="接口" className="min-w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <Option value="__all__">全部接口</Option>
                {["LC", "LC-DUPLEX", "SC", "MPO-8", "MPO-12", "MPO-24", "RJ45"].map((s) => (
                  <Option key={s} value={s}>
                    {s}
                  </Option>
                ))}
              </SelectContent>
            </Select>
          </>
        )}
        {kind !== "locations" && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={available}
              onChange={(e) => {
                setAvailable(e.target.checked)
                reset()
              }}
            />
            仅未插接且未预占
          </label>
        )}
        <Input
          className="min-w-0 flex-1 basis-52"
          aria-label="查询标签"
          value={text}
          placeholder="机房、机柜、线号、设备或扫码枪输入"
          onChange={(e) => update(e.target.value)}
        />
        <BarcodeScanButton validate={checkTag} onScan={update} />
      </div>
      {scan && !query.isFetching && (
        <p className="text-sm" role="status">
          {items[0]?.code.toLowerCase() === term.toLowerCase()
            ? "标签匹配 · " + items[0].label
            : "未找到对应的有效标签"}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={!items.length}
          onClick={() =>
            void downloadSheet(
              "配线清单",
              ["资源", "类型或接口", "标签或位置 UUID", "连接或机房 UUID"],
              items.map((i) => [i.label, i.connector, i.code, i.status]),
            )
          }
        >
          导出本页
        </Button>
        {kind !== "locations" && (
          <Button disabled={!items.length} onClick={() => setPrint(items)}>
            <Printer />
            打印本页标签
          </Button>
        )}
      </div>
      <DataTable
        columns={columns}
        data={items}
        loading={query.isPending}
        error={query.error}
        onRetry={() => query.refetch()}
        onRefresh={() => query.refetch()}
        serverPagination={{ ...page, total: query.data?.total ?? 0, onChange: setPage }}
        defaultPageSize={20}
        toolbarTitle="资源查找"
        emptyTitle="未找到匹配资源"
        emptyDescription="调整搜索范围或核对标签。"
      />
      {!!print.length && <PrintTags items={print} close={() => setPrint([])} />}
      {face && <Routes face={face} close={() => setFace(undefined)} />}
    </div>
  )
}
