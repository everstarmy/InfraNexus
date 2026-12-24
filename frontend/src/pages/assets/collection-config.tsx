import { CollectionActions } from "./collection-actions"
import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowUp, KeyRound } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { useConfirm } from "@/components/common/confirm-dialog"
import { getErrorMessage } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import { collection, type CollectionRow, type Plan, type Batch } from "@/services/collection"
import { useAuth } from "@/stores/auth-context"
import { CollectionCredentials } from "./collection-credentials"

const labels: Record<string, string> = {
  sticky: "保持当前可用地址",
  immediate: "主地址恢复后立即切回",
  delayed: "稳定后延迟切回",
}
export function collectionStatus(row: CollectionRow) {
  if (!row.adapter) return "未适配"
  if (!row.version) return "未配置"
  if (!row.enabled) return "已停用"
  if (row.block) return row.block
  return row.runnable?.length ? "已启用 · 可调度" : "已启用 · 暂无可调度任务"
}

export function CollectionConfig({
  ids,
  orderFor,
  close,
  done,
}: {
  ids: string[]
  orderFor?: (id: string) => { label: string; open: () => void } | undefined
  close: () => void
  done: () => void
}) {
  const client = useQueryClient()
  const { can } = useAuth()
  const confirm = useConfirm()
  const [credentials, setCredentials] = useState(false)
  const [node, setNode] = useState("")
  const [credential, setCredential] = useState("")
  const [enabled, setEnabled] = useState("")
  const [failback, setFailback] = useState("")
  const [delay, setDelay] = useState("300")
  const [addresses, setAddresses] = useState<Record<string, string[]>>({})
  const [preview, setPreview] = useState<{ plan: Plan; batch: Batch }>()
  const [busy, setBusy] = useState(false)
  const devices = useQuery({
    queryKey: ["collection", "config", ids],
    queryFn: async ({ signal }) => (await collection.query(ids, signal)).data,
    refetchOnWindowFocus: false,
  })
  const catalog = useQuery({
    queryKey: ["collection", "catalog"],
    queryFn: async ({ signal }) => (await collection.catalog(signal)).data,
  })
  const rows = devices.data ?? []
  const modelRows = Array.from(
    new Map(rows.filter((d) => !d.adapter).map((d) => [d.model_id, d])).values(),
  )
  const changed = !!(node || credential || enabled || failback || Object.keys(addresses).length)
  const loading = devices.isFetching || catalog.isFetching
  async function bind(row: CollectionRow, adapter: string) {
    if (
      !(await confirm({
        title: "关联型号与采集适配器？",
        description: "此关联适用于所有 " + row.model_name + " 设备，不会自动启用采集。",
        tone: "default",
        confirmText: "关联型号",
      }))
    )
      return
    setBusy(true)
    try {
      await collection.bind(row, adapter)
      await client.invalidateQueries({ queryKey: ["collection"] })
      notify.success("已关联适配器")
    } catch (e) {
      notify.error(getErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  function selected(d: CollectionRow) {
    return addresses[d.device_id] ?? (d.version ? d.address_ids : d.addresses.map((a) => a.id))
  }
  async function check() {
    const batch: Batch = {
      devices: rows.map((d) => ({
        device_id: d.device_id,
        version: d.version,
        address_ids: addresses[d.device_id] ?? (!d.version ? selected(d) : undefined),
      })),
      node_id: node || undefined,
      credential_id: credential || undefined,
      enabled: enabled ? enabled === "on" : undefined,
      failback: failback || undefined,
      delay_seconds: failback === "delayed" ? Number(delay) : undefined,
    }
    setBusy(true)
    try {
      const { data } = await collection.preview(batch)
      setPreview({ plan: data, batch })
    } catch (e) {
      notify.error(getErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  async function apply() {
    if (!preview?.plan.ready || busy) return
    if (
      enabled === "off" &&
      !(await confirm({
        title: "停止所选设备的采集？",
        description: "保留现有观测及历史记录。",
        confirmText: "停止采集",
        tone: "destructive",
      }))
    )
      return
    setBusy(true)
    try {
      await collection.apply(preview.batch, preview.plan.preview)
      notify.success("已保存 " + ids.length + " 台设备的采集配置")
      void client.invalidateQueries({ queryKey: ["collection"] })
      done()
    } catch (e) {
      notify.error(getErrorMessage(e))
      setPreview(undefined)
      await client.invalidateQueries({ queryKey: ["collection"] })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <DialogContent className="flex max-h-[90svh] flex-col gap-4 sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {preview ? "确认采集变更" : "配置采集"} · {ids.length} 台设备
          </DialogTitle>
          <DialogDescription>
            {preview
              ? "请核对每台设备的地址顺序、凭据和节点。存在阻断时整批不写入。"
              : "未修改的字段保持原值。新端点默认使用中心节点，采集开关默认关闭。"}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-4 overflow-y-auto px-1">
          {devices.isError || catalog.isError ? (
            <Button
              variant="outline"
              onClick={() => void client.invalidateQueries({ queryKey: ["collection"] })}
            >
              读取配置失败，重试
            </Button>
          ) : !devices.data || !catalog.data ? (
            <p role="status">正在读取配置…</p>
          ) : (
            <>
              {!preview && (
                <fieldset disabled={busy} className="grid grid-cols-12 gap-3 text-sm">
                  <label className="col-span-12 grid gap-1 sm:col-span-6">
                    采集节点
                    <Select
                      items={[
                        { value: "__keep__", label: "保持原值（新设备使用中心）" },
                        ...catalog.data.nodes.map((n) => ({ value: n.id, label: n.name })),
                      ]}
                      value={node === "" ? "__keep__" : node}
                      onValueChange={(value) => setNode(!value || value === "__keep__" ? "" : value)}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="保持原值（新设备使用中心）" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__keep__">保持原值（新设备使用中心）</SelectItem>
                        {catalog.data.nodes.map((n) => (
                          <SelectItem key={n.id} value={n.id}>
                            {n.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </label>
                  <div className="col-span-12 grid gap-1 sm:col-span-6">
                    <label htmlFor="collection-credential">认证凭据</label>
                    <div className="flex gap-1">
                      <Select
                        items={[
                          { value: "__keep__", label: "保持原值" },
                          ...catalog.data.credentials
                            .filter((n) => n.kind === "password")
                            .map((n) => ({ value: n.id, label: n.name })),
                        ]}
                        value={credential === "" ? "__keep__" : credential}
                        onValueChange={(value) => setCredential(!value || value === "__keep__" ? "" : value)}
                      >
                        <SelectTrigger id="collection-credential" className="min-w-0 flex-1">
                          <SelectValue placeholder="保持原值" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__keep__">保持原值</SelectItem>
                          {catalog.data.credentials
                            .filter((n) => n.kind === "password")
                            .map((n) => (
                              <SelectItem key={n.id} value={n.id}>
                                {n.name}
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                      {can("collection:credentials") && (
                        <Button
                          variant="outline"
                          size="icon"
                          aria-label="管理凭据"
                          onClick={() => setCredentials(true)}
                        >
                          <KeyRound />
                        </Button>
                      )}
                    </div>
                  </div>
                  <label className="col-span-12 grid gap-1 sm:col-span-6">
                    采集开关
                    <Select
                      items={{ __keep__: "保持原值", on: "启用采集", off: "停止采集" }}
                      value={enabled === "" ? "__keep__" : enabled}
                      onValueChange={(value) => setEnabled(!value || value === "__keep__" ? "" : value)}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="保持原值" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__keep__">保持原值</SelectItem>
                        <SelectItem value="on">启用采集</SelectItem>
                        <SelectItem value="off">停止采集</SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                  <label className="col-span-12 grid gap-1 sm:col-span-6">
                    回切策略
                    <Select
                      items={{ __keep__: "保持原值", ...labels }}
                      value={failback === "" ? "__keep__" : failback}
                      onValueChange={(value) => setFailback(!value || value === "__keep__" ? "" : value)}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="保持原值" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__keep__">保持原值</SelectItem>
                        {Object.entries(labels).map(([value, label]) => (
                          <SelectItem key={value} value={value}>
                            {label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </label>
                  {failback === "delayed" && (
                    <label className="col-span-12 grid gap-1">
                      稳定时长（1–86400 秒）
                      <Input
                        type="number"
                        min={1}
                        max={86400}
                        value={delay}
                        onChange={(e) => setDelay(e.target.value)}
                      />
                    </label>
                  )}
                  {modelRows.map((d) => (
                    <div
                      key={d.model_id}
                      className="col-span-12 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted p-3"
                    >
                      <span>{d.model_name} · 未适配</span>
                      {catalog.data.adapters.some((a) => a.category === d.category)
                        ? can("collection:models")
                          ? catalog.data.adapters
                              .filter((a) => a.category === d.category)
                              .map((a) => (
                                <Button
                                  key={a.id}
                                  size="sm"
                                  variant="outline"
                                  onClick={() => void bind(d, a.id)}
                                >
                                  关联 {a.code}
                                </Button>
                              ))
                          : "需要型号关联权限"
                        : "暂无此类型适配器"}
                    </div>
                  ))}
                </fieldset>
              )}
              <div className="space-y-2">
                {!preview && (
                  <div className="text-xs text-muted-foreground">
                    只可选择 IPAM
                    已分配的管理地址，首项优先。新增或改址请走设备工单。采集使用密码凭据。
                    {rows.some((d) => d.addresses.length > 1 && d.targets <= 1) && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          setAddresses((prev) => ({
                            ...prev,
                            ...Object.fromEntries(
                              rows
                                .filter((d) => d.addresses.length && d.targets <= 1)
                                .map((d) => [d.device_id, d.addresses.map((a) => a.id)]),
                            ),
                          }))
                        }
                      >
                        按 IPAM 主备顺序全选
                      </Button>
                    )}
                  </div>
                )}
                {(preview?.plan.items ?? rows).map((d) => {
                  const order = orderFor?.(d.device_id)
                  const chosen = preview ? d.address_ids : selected(d)
                  const ordered = [...new Set([...chosen, ...d.addresses.map((a) => a.id)])]
                  function change(next: string[]) {
                    setAddresses((prev) => ({ ...prev, [d.device_id]: next }))
                  }
                  return (
                    <section key={d.device_id} className="space-y-2 rounded-lg border p-3 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <strong>
                          {d.asset_code} · {d.model_name}
                        </strong>
                        <span>
                          {preview ? (d.enabled ? "启用采集" : "停止采集") : collectionStatus(d)}
                        </span>
                      </div>
                      <div className="break-words text-xs text-muted-foreground">
                        {d.adapter || "无适配器"} · {d.node || "未分配"} ·{" "}
                        {d.credential || "无有效凭据"} · {labels[d.failback] || labels.sticky}
                        {d.delay_seconds ? " " + d.delay_seconds + " 秒" : ""}
                      </div>
                      {preview ? (
                        <p className="font-mono text-xs">
                          {chosen
                            .map((id) => d.addresses.find((a) => a.id === id)?.address ?? "已失效")
                            .join(" → ")}
                        </p>
                      ) : ordered.length ? (
                        <div className="flex flex-wrap gap-2">
                          {ordered.map((id) => {
                            const ip = d.addresses.find((a) => a.id === id)
                            const index = chosen.indexOf(id)
                            return (
                              <div
                                key={id}
                                className="flex items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs"
                              >
                                <label className="flex items-center gap-2">
                                  <input
                                    type="checkbox"
                                    disabled={busy || (!ip && index < 0)}
                                    checked={index >= 0}
                                    onChange={() =>
                                      change(
                                        index < 0
                                          ? [...chosen, id]
                                          : chosen.filter((i) => i !== id),
                                      )
                                    }
                                  />
                                  {index >= 0 ? index + 1 + ". " : ""}
                                  {ip?.address ?? "失效地址"}
                                  {ip?.role === "primary_management"
                                    ? "（主）"
                                    : ip?.role === "backup_management"
                                      ? "（备）"
                                      : ""}
                                </label>
                                {index > 0 && (
                                  <Button
                                    size="icon-sm"
                                    variant="ghost"
                                    disabled={busy}
                                    aria-label={"优先使用 " + ip?.address}
                                    onClick={() => change([id, ...chosen.filter((i) => i !== id)])}
                                  >
                                    <ArrowUp />
                                  </Button>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">尚无管理地址</p>
                      )}
                      {!preview && order && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={async () => {
                            if (
                              changed &&
                              !(await confirm({
                                title: "离开采集配置？",
                                description:
                                  "尚未保存的采集修改将丢失。工单验收后可重新选择管理地址。",
                                confirmText: "前往工单",
                                tone: "default",
                              }))
                            )
                              return
                            order.open()
                          }}
                        >
                          {order.label}
                        </Button>
                      )}
                      {!preview && d.enabled && !d.block && !d.runnable?.length && (
                        <p className="text-xs text-muted-foreground">
                          请核对节点授权网段、采集策略和适配器支持的凭据类型。
                        </p>
                      )}
                      {d.pause_order_id && <p>工单暂停中，保留人工开关设置</p>}
                      {d.targets > 1 && (
                        <p className="break-all">
                          该入口关联 {d.targets} 台设备（{d.shared_assets.join("、")}
                          ）。仅可停止所选设备的采集。
                        </p>
                      )}
                      {d.block && <p className="text-xs text-destructive">{d.block}</p>}
                    </section>
                  )
                })}
              </div>
            </>
          )}
        </div>
        <CollectionActions
          device={rows.length === 1 ? rows[0] : undefined}
          disabled={!!preview || changed || loading || busy}
        />
        <DialogFooter>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => (preview ? setPreview(undefined) : close())}
          >
            {preview ? "返回修改" : "取消"}
          </Button>
          {preview ? (
            <Button disabled={busy || !preview.plan.ready} onClick={() => void apply()}>
              确认保存
            </Button>
          ) : (
            <Button
              disabled={
                busy ||
                loading ||
                !changed ||
                !rows.length ||
                devices.isError ||
                catalog.isError ||
                rows.some((d) => addresses[d.device_id]?.length === 0)
              }
              onClick={() => void check()}
            >
              预览变更
            </Button>
          )}
        </DialogFooter>
        {credentials && <CollectionCredentials close={() => setCredentials(false)} />}
      </DialogContent>
    </Dialog>
  )
}
