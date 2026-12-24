import { Link } from "react-router-dom"
import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Cable, RefreshCw } from "lucide-react"
import { useConfirm } from "@/components/common/confirm-dialog"
import { DataTable, type ColumnDef } from "@/components/data-table"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { getErrorMessage } from "@/lib/api-error"
import { formatDateTime } from "@/lib/format"
import { notify } from "@/lib/notify"
import { queryKeys } from "@/lib/query-keys"
import { createIdempotencyKey } from "@/services/receiving-metadata"
import { devicePorts, type DevicePort, type PortSelection } from "@/services/device-ports"
import { useAuth } from "@/stores/auth-context"

const issues: Record<string, string> = {
  missing_slot: "未登记槽位",
  missing_template: "原版本没有模板",
  duplicate_slot: "多个组件指向同一槽位",
  occupied_slot: "此槽位仍有其他组件的有效端口",
  installation_changed: "组件安装关系已改变，需按换件记录核对",
  unknown_blade: "无法确认机箱或刀片型号",
  invalid_slot: "无法识别刀片槽号",
  blade_slot_conflict: "刀片型号与槽位用途不符",
  port_count_conflict: "物理口数量与原组件规格不符",
  port_conflict: "已有端口、通道或安装来源与模板不符",
}

const columns: ColumnDef<DevicePort>[] = [
  {
    accessorKey: "port_name",
    header: "物理端口",
    cell: ({ row }) => (
      <Link
        className="font-mono font-semibold text-primary hover:underline"
        to={"/assets/ports/" + row.original.id}
      >
        {row.original.port_name}
      </Link>
    ),
  },
  { id: "slot", header: "所在位置", accessorFn: (p) => p.slot_key ?? "机身固定口" },
  { accessorKey: "protocol", header: "协议" },
  { accessorKey: "connector_type", header: "连接器" },
  {
    id: "speed",
    header: "通道速率",
    accessorFn: (p) => p.speed_bps,
    cell: ({ row }) => (
      <span className="tabular-nums">{row.original.speed_bps / 1_000_000} Mbps</span>
    ),
  },
  {
    id: "channels",
    header: "通道 / Index",
    accessorFn: (p) =>
      p.terminations.map((t) => t.number + " / " + (t.port_index ?? "未知")).join(" · "),
    cell: ({ row }) => (
      <div className="flex flex-wrap gap-1">
        {row.original.terminations.map((t) => (
          <Badge variant="outline" className="font-mono" key={t.id} title={t.id}>
            {t.number} / {t.port_index ?? "未知"}
          </Badge>
        ))}
      </div>
    ),
  },
  {
    accessorKey: "valid_from",
    header: "生效时间",
    cell: ({ row }) => formatDateTime(row.original.valid_from),
  },
  {
    accessorKey: "id",
    header: "端口 UUID",
    cell: ({ row }) => <span className="select-all font-mono text-xs">{row.original.id}</span>,
  },
]

export const portsKey = (id: string) => [...queryKeys.assetDevice(id), "ports"] as const

function Backfill({ id, close }: { id: string; close: () => void }) {
  const [selections, setSelections] = useState<PortSelection[]>([])
  const client = useQueryClient()
  const confirm = useConfirm()
  const preview = useQuery({
    queryKey: [...portsKey(id), "preview", selections],
    queryFn: async ({ signal }) => (await devicePorts.preview(id, selections, signal)).data,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  })
  const plan = preview.data
  const submit = useMutation({
    mutationFn: ({ hash, key }: { hash: string; key: string }) =>
      devicePorts.backfill(id, selections, hash, key),
    onSuccess: ({ data }) => {
      notify.success(
        `已补建 ${data.created} 个端口、${data.terminations} 个端面，跳过 ${data.skipped} 个位置`,
      )
      close()
      void client.invalidateQueries({ queryKey: ["port-ledger"] })
      void client.invalidateQueries({ queryKey: portsKey(id) })
      void client.invalidateQueries({ queryKey: ["receiving", "asset-devices", "history", id] })
    },
    onError: (e) => {
      notify.error(getErrorMessage(e, "补建结果未确认，请刷新预览后核对"))
      void client.invalidateQueries({ queryKey: portsKey(id) })
    },
  })
  const busy = preview.isFetching || submit.isPending
  function select(host_id: string, revision_id: string) {
    const next = selections.filter((s) => s.host_id !== host_id)
    if (revision_id) next.push({ host_id, revision_id })
    setSelections(next)
  }
  return (
    <section aria-label="端口补建预览" className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto text-sm font-semibold">端口补建预览</h3>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => preview.refetch()}>
          <RefreshCw />
          刷新预览
        </Button>
        <Button size="sm" variant="outline" disabled={submit.isPending} onClick={close}>
          关闭
        </Button>
      </div>
      {preview.isError ? (
        <div role="alert" className="space-y-2 text-sm text-destructive">
          <p>{getErrorMessage(preview.error, "预览失败，请重新核对安装关系与模板")}</p>
          {selections.length > 0 && (
            <Button size="sm" variant="outline" onClick={() => setSelections([])}>
              重置模板选择
            </Button>
          )}
        </div>
      ) : !plan ? (
        <p role="status" className="text-sm text-muted-foreground">
          正在核对配置与已生成的端口…
        </p>
      ) : (
        <>
          <div className="grid grid-cols-12 gap-2">
            {(
              [
                ["待补建端口", plan.create_count],
                ["已有端口", plan.existing_count],
                ["信息不足", plan.unknown_count],
                ["冲突位置", plan.conflict_count],
              ] as const
            ).map(([label, value]) => (
              <div
                className="col-span-6 rounded-lg bg-muted/50 px-3 py-2 sm:col-span-3"
                key={label}
              >
                <span className="text-xs text-muted-foreground">{label}</span>
                <p className="text-xl font-semibold tabular-nums">{value}</p>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            按当前配置 v{plan.configuration_version}{" "}
            核对。原版本没有模板时，可为该设备或组件选择同型号的已发布版本，仅用于补建端口。
          </p>
          <div className="max-h-[50svh] divide-y overflow-auto">
            {plan.hosts.map((h) => (
              <div className="space-y-2 py-3 text-sm" key={h.host_id}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="break-all font-medium">{h.name}</span>
                  <Badge variant="outline">
                    {h.host_id === id ? "机身" : h.slot_key || "槽位未知"}
                  </Badge>
                  {h.revision_no > 0 && (
                    <span className="text-xs text-muted-foreground">模板版本 v{h.revision_no}</span>
                  )}
                  <span className="ml-auto text-xs">
                    {h.existing} 已有 · {h.missing.length} 待补建
                  </span>
                </div>
                {h.host_id !== id && (
                  <p className="break-all font-mono text-xs text-muted-foreground">{h.host_id}</p>
                )}
                {h.options.length > 0 &&
                  (!h.issue ||
                    h.issue === "missing_template" ||
                    h.issue === "port_count_conflict") && (
                    <Select
                      items={[
                        { value: "__keep__", label: "保留原配置，不补建" },
                        ...h.options.map((o) => ({
                          value: o.id,
                          label: `v${o.revision_no} ${o.name} · ${o.count} 个物理口`,
                        })),
                      ]}
                      disabled={busy}
                      value={selections.find((s) => s.host_id === h.host_id)?.revision_id ?? "__keep__"}
                      onValueChange={(value) => select(h.host_id, !value || value === "__keep__" ? "" : value)}
                    >
                      <SelectTrigger aria-label={`为 ${h.name} 选择模板`} className="max-w-full">
                        <SelectValue placeholder="保留原配置，不补建" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__keep__">保留原配置，不补建</SelectItem>
                        {h.options.map((o) => (
                          <SelectItem key={o.id} value={o.id}>
                            v{o.revision_no} {o.name} · {o.count} 个物理口
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                {h.issue && (
                  <p className="text-xs text-muted-foreground">
                    {issues[h.issue] ?? h.issue}，本次跳过
                  </p>
                )}
                {h.missing.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {h.missing.map((p) => (
                      <div
                        key={p.name}
                        className="max-w-full break-all rounded-md border px-2 py-1 text-xs"
                      >
                        <span className="font-mono font-semibold">{p.name}</span> · {p.protocol} ·{" "}
                        {p.connector} · {p.speed_mbps} Mbps
                        <p className="font-mono text-muted-foreground">
                          {p.channels
                            .map((c) => `${c.number} / Index ${c.index ?? "未知"}`)
                            .join(" · ")}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              仅新增可确认的端口。已有端口、采购配置和接线保持原样。
            </p>
            <Button
              size="sm"
              disabled={busy || !plan.create_count}
              onClick={() =>
                confirm({
                  title: `补建 ${plan.create_count} 个物理端口？`,
                  description: `跳过 ${plan.unknown_count + plan.conflict_count} 个未确认或冲突的位置。提交后将生成独立的端口和端面 UUID。`,
                  confirmText: "确认补建",
                  tone: "default",
                  onConfirm: () =>
                    submit
                      .mutateAsync({
                        hash: plan.preview_hash,
                        key: createIdempotencyKey("port-backfill"),
                      })
                      .catch(() => undefined),
                })
              }
            >
              {submit.isPending ? "补建中…" : "补建端口"}
            </Button>
          </div>
        </>
      )}
    </section>
  )
}

export function DevicePorts({ id }: { id: string }) {
  const { can } = useAuth()
  const [open, setOpen] = useState(false)
  const query = useQuery({
    queryKey: portsKey(id),
    queryFn: async ({ signal }) => (await devicePorts.list(id, signal)).data,
  })
  const allowed = can("assets:devices:backfill-ports")
  return (
    <div className="min-w-0 space-y-4">
      {allowed && open && <Backfill key={id} id={id} close={() => setOpen(false)} />}
      <DataTable
        columns={columns}
        data={query.data ?? []}
        getRowId={(p) => p.id}
        defaultPageSize={20}
        toolbarTitle="有效端口"
        searchPlaceholder="搜索端口、槽位、通道或 UUID"
        loading={query.isPending}
        error={query.error}
        onRetry={() => query.refetch()}
        onRefresh={() => query.refetch()}
        emptyTitle="暂无有效端口"
        emptyDescription="新设备验收时按已发布模板生成端口。存量设备可通过补建预览核对。"
        actions={
          <>
            {can("assets:devices:history") && (
              <Link
                className="text-sm text-primary hover:underline"
                to={"/assets/ports/history?search=" + encodeURIComponent(id)}
              >
                端口历史
              </Link>
            )}
            {allowed && !open ? (
              <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
                <Cable />
                补建预览
              </Button>
            ) : null}
          </>
        }
      />
    </div>
  )
}
