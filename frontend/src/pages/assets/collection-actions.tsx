import { useState, useEffect } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { NativeSelect } from "@/components/ui/native-select"
import { useConfirm } from "@/components/common/confirm-dialog"
import { notify } from "@/lib/notify"
import { getErrorMessage } from "@/lib/api-error"
import { useAuth } from "@/stores/auth-context"
import {
  polls,
  reasons,
  capabilities,
  type Capability,
  type PollRecord,
  type CollectionRow,
} from "@/services/collection"

const states = {
  queued: "排队中",
  running: "采集中",
  expired: "已超时",
  succeeded: "采集完成",
  failed: "采集失败",
  canceled: "已取消",
}
function Progress({ initial }: { initial: PollRecord }) {
  const client = useQueryClient()
  const key = ["collection-task", initial.id]
  const task = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => (await polls.task(initial.id, signal)).data,
    initialData: initial,
    refetchInterval: (q) =>
      ["queued", "running"].includes(q.state.data?.state ?? "") ? 4000 : false,
  })
  const active = task.data.state === "queued" || task.data.state === "running"
  useEffect(() => {
    if (!active) return
    const stream = polls.stream(initial.id)
    stream.addEventListener("collection.task", (e) => {
      const row = JSON.parse((e as MessageEvent<string>).data) as PollRecord
      if (row.id === initial.id) client.setQueryData(["collection-task", row.id], row)
    })
    stream.onerror = () => stream.close()
    return () => stream.close()
  }, [active, client, initial.id])
  return (
    <span role="status">
      {capabilities[task.data.capability]} · {states[task.data.state]} {reasons[task.data.reason]}{" "}
      {task.isError ? "进度查询失败，正在重试" : ""}
    </span>
  )
}

function PolicyEditor({ device }: { device: CollectionRow }) {
  const client = useQueryClient()
  const confirm = useConfirm()
  const [scope, setScope] = useState(device.device_id)
  const [cap, setCap] = useState<Capability>("configuration")
  const [saving, setSaving] = useState(false)
  const rows = useQuery({
    queryKey: ["collection", "policies"],
    queryFn: async ({ signal }) => (await polls.policies(signal)).data,
  })
  const scopes = [
    { id: device.device_id, title: "当前设备" },
    { id: device.category, title: "同类型全部设备" },
    { id: "global", title: "全局默认" },
  ]
  const source = scopes
    .slice(scopes.findIndex((s) => s.id === scope))
    .find((s) => rows.data?.some((p) => p.scope === s.id && p.capability === cap))
  const rule = rows.data?.find((p) => p.scope === source?.id && p.capability === cap)
  if (!rule) return <span>{rows.isError ? "策略读取失败" : "正在读取策略…"}</span>
  return (
    <form
      className="grid grid-cols-12 gap-2 rounded-lg border p-3 text-sm"
      key={scope + cap + rule.version + rule.scope}
      onSubmit={async (e) => {
        e.preventDefault()
        const data = new FormData(e.currentTarget)
        const patch = {
          scope,
          capability: cap,
          version: rule.scope === scope ? rule.version : 0,
          enabled: data.get("enabled") === "yes",
          interval_seconds: Number(data.get("interval")),
          timeout_seconds: Number(data.get("timeout")),
        }
        if (
          !(await confirm({
            title: "保存采集策略？",
            description:
              scopes.find((s) => s.id === scope)?.title +
              " · " +
              capabilities[cap] +
              "，更具体的策略优先。",
            confirmText: "保存策略",
          }))
        )
          return
        setSaving(true)
        try {
          await polls.save(patch)
          notify.success("策略已保存")
          await client.invalidateQueries({ queryKey: ["collection"] })
        } catch (err) {
          notify.error(getErrorMessage(err))
          await rows.refetch()
        } finally {
          setSaving(false)
        }
      }}
    >
      <label className="col-span-12 grid gap-1 sm:col-span-6">
        策略范围
        <NativeSelect value={scope} onChange={(e) => setScope(e.target.value)}>
          {scopes.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </NativeSelect>
      </label>
      <label className="col-span-12 grid gap-1 sm:col-span-6">
        采集能力
        <NativeSelect value={cap} onChange={(e) => setCap(e.target.value as Capability)}>
          {Object.entries(capabilities).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </NativeSelect>
      </label>
      <label className="col-span-12 grid gap-1 sm:col-span-4">
        开关
        <NativeSelect name="enabled" defaultValue={rule.enabled ? "yes" : "no"}>
          <option value="yes">开启</option>
          <option value="no">关闭</option>
        </NativeSelect>
      </label>
      <label className="col-span-6 grid gap-1 sm:col-span-4">
        周期（秒）
        <Input
          name="interval"
          type="number"
          min={1}
          max={604800}
          required
          defaultValue={rule.interval_seconds}
        />
      </label>
      <label className="col-span-6 grid gap-1 sm:col-span-4">
        超时（秒）
        <Input
          name="timeout"
          type="number"
          min={1}
          max={3600}
          required
          defaultValue={rule.timeout_seconds}
        />
      </label>
      <div className="col-span-12 flex flex-wrap items-center justify-between gap-2">
        <span>当前来源 · {source?.title}</span>
        <Button type="submit" size="sm" disabled={saving}>
          保存策略
        </Button>
      </div>
    </form>
  )
}

export function CollectionActions({
  device,
  disabled,
}: {
  device?: CollectionRow
  disabled: boolean
}) {
  const { can } = useAuth()
  const [editing, setEditing] = useState(false)
  const [cap, setCap] = useState<Capability>()
  const [task, setTask] = useState<PollRecord>()
  const [busy, setBusy] = useState(false)
  const choices = device?.runnable ?? []
  const selected = cap && choices.includes(cap) ? cap : choices[0]
  return (
    <div className="grid gap-2 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-center gap-2">
        {can("collection:test") && (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || busy || !device?.can_probe}
            onClick={async () => {
              if (!device) return
              setBusy(true)
              try {
                const { data } = await polls.test(device)
                if (data.failure) {
                  notify.error(reasons[data.failure] ?? "身份验证未通过")
                  return
                }
                const address = device.addresses.find((a) => a.id === data.address_id)?.address
                notify.success(address ? "身份验证通过 · " + address : "离线样本身份匹配")
              } catch (err) {
                notify.error(getErrorMessage(err))
              } finally {
                setBusy(false)
              }
            }}
          >
            测试连接
          </Button>
        )}
        {can("collection:run") && (
          <>
            {selected && (
              <NativeSelect
                aria-label="立即采集能力"
                value={selected}
                onChange={(e) => setCap(e.target.value as Capability)}
              >
                {choices.map((c) => (
                  <option key={c} value={c}>
                    {capabilities[c]}
                  </option>
                ))}
              </NativeSelect>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={!selected || busy || disabled}
              onClick={async () => {
                if (!device || !selected) return
                setBusy(true)
                try {
                  setTask((await polls.run(device, selected)).data)
                } catch (e) {
                  notify.error(getErrorMessage(e))
                } finally {
                  setBusy(false)
                }
              }}
            >
              立即采集
            </Button>
          </>
        )}
        {device && can("collection:policy") && (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => setEditing(!editing)}
          >
            {editing ? "收起策略" : "采集策略"}
          </Button>
        )}
        {task ? (
          <Progress key={task.id} initial={task} />
        ) : (
          <span>
            {!device
              ? "单台设备可查看执行能力"
              : selected
                ? "使用已保存配置，含排队最多 90 秒"
                : "当前没有可执行能力，保存配置不会访问设备。"}
          </span>
        )}
      </div>
      {editing && device && !disabled && <PolicyEditor device={device} />}
    </div>
  )
}
