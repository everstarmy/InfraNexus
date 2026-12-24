import { useState } from "react"
import { Link } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { formatDateTime } from "@/lib/format"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { assetsService, type WarrantyRepair, type WarrantyRepairListItem } from "@/services/assets"
import { createIdempotencyKey } from "@/services/receiving-metadata"
import { useAuth } from "@/stores/auth-context"
import { queryKeys } from "@/lib/query-keys"
import { mountQueries } from "@/pages/work-orders/mount-query"
import { getErrorMessage } from "@/lib/api-error"

import { RepairHandling } from "./repair-handling"

function FollowRepair({ repair }: { repair: WarrantyRepairListItem }) {
  const [draft, setDraft] = useState<{
    date: string
    note: string
    version: number
    key: string
  } | null>(null)
  const client = useQueryClient()
  const follow = useMutation({
    mutationFn: (input: NonNullable<typeof draft>) =>
      assetsService.followRepair(
        repair.id,
        input.version,
        input.date || null,
        input.note.trim(),
        input.key,
      ),
    onSuccess: async () => {
      setDraft(null)
      await client.invalidateQueries({ queryKey: ["device-repairs"] })
    },
    onError: () => client.invalidateQueries({ queryKey: ["device-repairs"] }),
  })
  if (!draft)
    return (
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          follow.reset()
          setDraft({
            date: repair.promised_date ?? "",
            note: "",
            version: repair.version,
            key: createIdempotencyKey("follow"),
          })
        }}
      >
        登记跟进
      </Button>
    )
  function edit(field: "date" | "note", value: string) {
    setDraft((d) => (d ? { ...d, [field]: value, key: createIdempotencyKey("follow") } : d))
  }
  return (
    <fieldset disabled={follow.isPending} className="space-y-2">
      <label>
        厂商承诺到货日（未承诺可留空）
        <Input type="date" value={draft.date} onChange={(e) => edit("date", e.target.value)} />
      </label>
      <label>
        本次联系记录
        <Input maxLength={1024} value={draft.note} onChange={(e) => edit("note", e.target.value)} />
      </label>
      <div className="flex gap-2">
        <Button size="sm" disabled={!draft.note.trim()} onClick={() => follow.mutate(draft)}>
          保存跟进
        </Button>
        <Button size="sm" variant="outline" onClick={() => setDraft(null)}>
          取消
        </Button>
      </div>
      {follow.isError && <p role="alert">{getErrorMessage(follow.error)}</p>}
    </fieldset>
  )
}

function Replenishment({ repair }: { repair: WarrantyRepair }) {
  const [serial, setSerial] = useState("")
  const [key, setKey] = useState(() => createIdempotencyKey("warranty"))
  const client = useQueryClient()
  const receipt = useMutation({
    mutationFn: () => assetsService.receiveRepair(repair.device_id, repair.id, serial.trim(), key),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ["device-repairs"] }),
        client.invalidateQueries({ queryKey: ["disk-stock-policies"] }),
        client.invalidateQueries({ queryKey: ["disk-repair-report"] }),
        client.invalidateQueries({ queryKey: queryKeys.assetComponentsAll }),
        client.invalidateQueries({
          queryKey: mountQueries.options("part-catalog", repair.device_id),
        }),
      ]),
  })
  return (
    <div className="flex flex-wrap gap-2">
      <Input
        className="w-auto"
        aria-label="厂商补件 SN"
        placeholder="厂商补件 SN"
        maxLength={128}
        disabled={receipt.isPending}
        value={serial}
        onChange={(e) => {
          setSerial(e.target.value)
          setKey(createIdempotencyKey("warranty"))
        }}
      />
      <Button
        size="sm"
        disabled={receipt.isPending || !serial.trim()}
        onClick={() => receipt.mutate()}
      >
        补件入原领料库位
      </Button>
      {receipt.isError && <span role="alert">{getErrorMessage(receipt.error)}</span>}
    </div>
  )
}

function useRepairList(device: string | undefined, page: number) {
  return useQuery({
    queryKey: ["device-repairs", device, page],
    queryFn: ({ signal }) => assetsService.repairs(device, page, signal),
    refetchInterval: device ? false : 60_000,
  })
}

export function WarehouseReminder() {
  const records = useRepairList(undefined, 1)
  const data = records.data?.data
  if (records.isError)
    return (
      <p role="alert">
        库房待补件提醒加载失败{" "}
        <Button variant="link" onClick={() => records.refetch()}>
          重试
        </Button>
      </p>
    )
  const oldest = data?.items[0]
  if (!oldest || !data?.total) return null
  return (
    <section
      aria-label="库房待补件提醒"
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/30 bg-warning-soft/50 px-3.5 py-2.5"
    >
      <div className="min-w-0 flex-1">
        <h2 className="text-[13px] font-medium text-foreground">库房有 {data.total} 件垫用备件待厂商补回</h2>
        <p className="truncate text-xs text-muted-foreground tabular-nums">
          最早一笔已等 {oldest.waiting_days} 天 · {oldest.vendor} · {oldest.order_number} · 垫用盘{" "}
          {oldest.installed_label}
        </p>
      </div>
      <Button
        size="sm"
        variant="outline"
        nativeButton={false}
        render={<Link to="/assets/components?replenishments=1" />}
      >
        查看待补件
      </Button>
    </section>
  )
}

export function DeviceRepairs({ device }: { device?: string }) {
  const { can } = useAuth()
  const [page, setPage] = useState(1)
  const records = useRepairList(device, page)
  if (records.isError)
    return (
      <p role="alert">
        维修记录加载失败{" "}
        <Button variant="link" onClick={() => records.refetch()}>
          重试
        </Button>
      </p>
    )
  const data = records.data?.data
  if (!data?.total)
    return device ? null : <p>{records.isLoading ? "正在读取待补件…" : "暂无待补件"}</p>
  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h2 className="font-medium">{device ? "维修与厂商补件" : "待厂商补件"}</h2>
      {!data.items.length && <p>本页待办已处理完，可返回上一页。</p>}
      {data.items.map((r) => (
        <article key={r.id} className="grid gap-2 border-t pt-2 text-sm">
          <p>
            {r.vendor} · {r.fault} ·{" "}
            {r.supply === "vendor"
              ? "厂商直供"
              : r.received_id
                ? "库房垫件 · 已补库"
                : "库房垫件 · 待补库"}
          </p>
          <p>
            装机件 {r.installed_label} · 故障件 {r.failed_label}{" "}
            {r.disposition === "vendor" ? "换件时已交厂商" : "换件时隔离留存"}
          </p>
          <p>
            维修工单{" "}
            {can("work-orders:read") ? (
              <Link className="text-primary" to={`/work-orders/${r.order_id}`}>
                {r.order_number}
              </Link>
            ) : (
              r.order_number
            )}
            {r.supply === "stock" && !r.received_id && (
              <>
                {" "}
                · 已等 {r.waiting_days} 天 · 垫用登记于 {formatDateTime(r.created_at)}
              </>
            )}
          </p>
          {device && <RepairHandling repair={r} />}
          <div className="flex gap-3 text-primary">
            {!device && can("assets:devices:read") && (
              <Link to={`/assets/devices/${r.device_id}`}>维修设备</Link>
            )}
            {can("assets:components:read") && (
              <>
                <Link to={`/assets/components/${r.failed_id}`}>故障件</Link>
                <Link to={`/assets/components/${r.installed_id}`}>装机件</Link>
                {r.received_id && <Link to={`/assets/components/${r.received_id}`}>补库件</Link>}
              </>
            )}
          </div>
          {r.supply === "stock" && (
            <div className="space-y-1">
              {!r.received_id && (
                <p>
                  {r.promised_date
                    ? `${r.overdue ? "已逾期" : "承诺到货"} · ${r.promised_date}`
                    : "厂商尚未承诺到货日期"}
                </p>
              )}
              {r.contacted_at && (
                <p>
                  最近联系 · {r.follower_name} · {formatDateTime(r.contacted_at)} · {r.contact_note}
                </p>
              )}
              {!r.received_id && can("assets:components:follow-warranty") && (
                <FollowRepair repair={r} />
              )}
            </div>
          )}
          {r.supply === "stock" && !r.received_id && can("assets:components:receive-warranty") && (
            <Replenishment repair={r} />
          )}
        </article>
      ))}
      {(data.total > data.page_size || page > 1) && (
        <div>
          <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
            上一页
          </Button>
          <Button disabled={page * data.page_size >= data.total} onClick={() => setPage(page + 1)}>
            下一页
          </Button>
        </div>
      )}
    </section>
  )
}
