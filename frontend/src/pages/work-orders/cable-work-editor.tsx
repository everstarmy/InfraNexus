import type { MountOrderDetail } from "@/services/work-orders"
import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem as Option,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { cabList, getTrace } from "@/services/cabling"
import { cableActions, type CableWork } from "@/services/work-orders"
import { getErrorMessage } from "@/lib/api-error"
import { useAuth } from "@/stores/auth-context"

export function CableWorkEditor({
  value: p,
  disabled,
  onChange,
}: {
  value: CableWork
  disabled: boolean
  onChange: (p: CableWork) => void
}) {
  const { can } = useAuth()
  const read = can("assets:cabling:read")
  const [term, setTerm] = useState(p.label?.split(" · ")[0] ?? "")
  const [place, setPlace] = useState("")
  const search = useDebouncedValue(term, 250)
  const faceSearch = useDebouncedValue(place, 250)
  const logical = p.operation === "activate" || p.operation === "release"
  const target = p.operation === "connect" || p.operation === "move"
  const ends = useQuery({
    queryKey: ["cabling", "work", search, p.operation],
    enabled: read,
    queryFn: ({ signal }) =>
      cabList("ends", { search, page_size: 100, available: p.operation === "connect" }, signal),
  })
  const end = ends.data?.items.find((e) => e.id === p.end_id)
  const faces = useQuery({
    queryKey: ["cabling", "work-face", faceSearch, end?.connector],
    enabled: read && target && !!end,
    queryFn: ({ signal }) =>
      cabList(
        "faces",
        { search: faceSearch, connector: end?.connector, page_size: 100, available: true },
        signal,
      ),
  })
  const lane = p.lane || 1
  const path = useQuery({
    queryKey: ["cabling", "work-trace", p.end_id, lane, p.pair],
    enabled: read && logical && !!p.end_id,
    retry: false,
    queryFn: ({ signal }) =>
      Promise.all(
        Array.from({ length: p.pair ? 2 : 1 }, (_, i) =>
          getTrace({ kind: "end", id: p.end_id }, lane + i, signal),
        ),
      ),
  })
  const error = ends.error || faces.error || path.error
  if (!read) return <p role="alert">选择插头需要配线资源读取权限</p>
  return (
    <fieldset disabled={disabled} className="grid grid-cols-12 gap-3 text-sm">
      <label className="col-span-12 grid gap-1 md:col-span-4">
        线路操作
        <Select
          value={p.operation}
          items={cableActions}
          onValueChange={(next) => {
            if (!next) return
            onChange({
              operation: next as CableWork["operation"],
              end_id: "",
              expected_version: 0,
            })
            setPlace("")
          }}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(cableActions).map(([k, name]) => (
              <Option key={k} value={k}>
                {name}
              </Option>
            ))}
          </SelectContent>
        </Select>
      </label>
      <label className="col-span-12 grid gap-1 md:col-span-4">
        搜索线号或插头
        <Input
          value={term}
          onChange={(e) => {
            setTerm(e.target.value)
            onChange({ operation: p.operation, end_id: "", expected_version: 0 })
          }}
        />
      </label>
      <label className="col-span-12 grid min-w-0 gap-1 md:col-span-4">
        线缆插头
        <Select
          value={p.end_id || "__empty__"}
          items={[
            { value: "__empty__", label: "请选择插头" },
            ...(p.end_id && !end ? [{ value: p.end_id, label: p.label || p.end_id }] : []),
            ...(ends.data?.items
              .filter((e) => p.operation === "connect" || e.connection_id)
              .map((e) => ({
                value: e.id,
                label: `${e.label} · ${e.face_label || e.connector}`,
              })) ?? []),
          ]}
          onValueChange={(raw) => {
            const next = !raw || raw === "__empty__" ? "" : raw
            const plug = ends.data?.items.find((x) => x.id === next)
            onChange({
              operation: p.operation,
              end_id: plug?.id || "",
              expected_version: plug?.version || 0,
              lane: logical ? 1 : undefined,
            })
          }}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <Option value="__empty__">请选择插头</Option>
            {p.end_id && !end && <Option value={p.end_id}>{p.label || p.end_id}</Option>}
            {ends.data?.items
              .filter((e) => p.operation === "connect" || e.connection_id)
              .map((e) => (
                <Option key={e.id} value={e.id}>
                  {e.label} · {e.face_label || e.connector}
                </Option>
              ))}
          </SelectContent>
        </Select>
      </label>
      {ends.data && ends.data.total > 100 && (
        <p className="col-span-12 text-xs text-muted-foreground">
          仅显示前 100 个候选项，请按线号缩小范围。
        </p>
      )}
      {target && p.end_id && (
        <>
          <label className="col-span-12 grid gap-1 md:col-span-4">
            搜索架号或资产编号
            <Input
              value={place}
              onChange={(e) => {
                setPlace(e.target.value)
                onChange({ ...p, target: undefined })
              }}
            />
          </label>
          <label className="col-span-12 grid min-w-0 gap-1 md:col-span-8">
            空闲目标端面
            <Select
              value={p.target || "__empty__"}
              items={[
                { value: "__empty__", label: "请选择目标端面" },
                ...(p.target && !faces.data?.items.some((f) => f.id === p.target)
                  ? [{ value: p.target, label: p.label || p.target }]
                  : []),
                ...(faces.data?.items
                  .filter((f) => end?.kind !== "trunk" || f.side !== "device")
                  .map((f) => ({ value: f.id, label: f.label })) ?? []),
              ]}
              onValueChange={(next) =>
                onChange({ ...p, target: !next || next === "__empty__" ? undefined : next })
              }
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <Option value="__empty__">请选择目标端面</Option>
                {p.target && !faces.data?.items.some((f) => f.id === p.target) && (
                  <Option value={p.target}>{p.label || p.target}</Option>
                )}
                {faces.data?.items
                  .filter((f) => end?.kind !== "trunk" || f.side !== "device")
                  .map((f) => (
                    <Option key={f.id} value={f.id}>
                      {f.label}
                    </Option>
                  ))}
              </SelectContent>
            </Select>
          </label>
        </>
      )}
      {logical && end && (
        <>
          <label className="col-span-12 grid gap-1 md:col-span-4">
            占用范围
            <Select
              value={lane + (p.pair ? "p" : "")}
              items={[
                ...Array.from({ length: end.lanes }, (_, i) => ({
                  value: String(i + 1),
                  label: `通道 ${i + 1}`,
                })),
                ...Array.from({ length: Math.floor(end.lanes / 2) }, (_, i) => ({
                  value: 2 * i + 1 + "p",
                  label: `芯对 ${2 * i + 1}–${2 * i + 2}`,
                })),
              ]}
              onValueChange={(next) => {
                if (!next) return
                onChange({
                  ...p,
                  lane: parseInt(next),
                  pair: next.endsWith("p"),
                  versions: undefined,
                })
              }}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Array.from({ length: end.lanes }, (_, i) => (
                  <Option key={i} value={String(i + 1)}>
                    通道 {i + 1}
                  </Option>
                ))}
                {Array.from({ length: Math.floor(end.lanes / 2) }, (_, i) => (
                  <Option key={"p" + i} value={2 * i + 1 + "p"}>
                    芯对 {2 * i + 1}–{2 * i + 2}
                  </Option>
                ))}
              </SelectContent>
            </Select>
          </label>
          <div className="col-span-12 space-y-2 md:col-span-8">
            {path.data?.map((t) => (
              <p key={t.version} className="break-all text-xs">
                {t.hops[0].label} → {t.hops.at(-1)?.label} · {t.hops.length} 个节点 ·{" "}
                {t.version.slice(0, 12)}
              </p>
            ))}
            {path.data &&
              (path.data.every((t) => t.left === "device" && t.right === "device") ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onChange({ ...p, versions: path.data.map((t) => t.version) })}
                >
                  {path.data.every((t, i) => t.version === p.versions?.[i])
                    ? "已确认路径版本"
                    : "确认路径版本"}
                </Button>
              ) : (
                <p className="text-destructive">线路未完整连接两台设备，请先核对插接和映射。</p>
              ))}
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="col-span-12 text-destructive">
          {getErrorMessage(error, "读取配线资源失败")}
        </p>
      )}
    </fieldset>
  )
}

export function CableSnapshots({ order }: { order: MountOrderDetail }) {
  return (
    <>
      {order.cable_paths && (
        <details className="rounded-lg border p-3 text-sm">
          <summary className="cursor-pointer font-medium">线路验收快照</summary>
          {Object.entries(order.cable_paths).map(([id, paths]) => (
            <section key={id} className="mt-3 space-y-2">
              <strong>{order.tasks.find((t) => t.id === id)?.title}</strong>
              {paths.map((path) => (
                <details key={path.version} className="rounded-md bg-muted p-2">
                  <summary className="cursor-pointer">
                    {path.hops.length} 个节点 · 版本 {path.version.slice(0, 12)} ·{" "}
                    {new Date(path.as_of).toLocaleString()}
                  </summary>
                  <ol className="list-inside list-decimal space-y-1 py-2">
                    {path.hops.map((h, i) => (
                      <li key={i} className="break-all">
                        {h.label} · 通道 {h.lane}
                        {h.core > 0 && " · 第 " + h.core + " 芯"}
                      </li>
                    ))}
                  </ol>
                </details>
              ))}
            </section>
          ))}
        </details>
      )}
    </>
  )
}
