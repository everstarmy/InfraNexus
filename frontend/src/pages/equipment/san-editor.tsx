import { useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Pencil, Plus } from "lucide-react"
import { useConfirm } from "@/components/common/confirm-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { getErrorMessage } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import { queryKeys } from "@/lib/query-keys"
import { assetsService, type LogicalObject as Row } from "@/services/assets"
import { createIdempotencyKey } from "@/services/receiving-metadata"
import { useAuth } from "@/stores/auth-context"
import type { Device } from "./equipment-data"
import { activeText, expandZone, kinds, parseActive, scope, type Kind } from "./san"

type Props = { device: Device; row?: Row; initial?: Partial<Row>; label?: string }
export function SANAction(props: Props) {
  const { can } = useAuth()
  const [draft, setDraft] = useState<Props>()
  if (!can("assets:devices:edit-san")) return null
  return (
    <>
      <Button size="sm" variant={props.row ? "ghost" : "outline"} onClick={() => setDraft(props)}>
        {props.row ? <Pencil /> : <Plus />}
        {props.label ?? (props.row ? "编辑" : "新增记录")}
      </Button>
      {draft && <Editor {...draft} close={() => setDraft(undefined)} />}
    </>
  )
}

const fields: Record<string, string> = {
  index: "Index",
  "default-index": "Default Index",
  wwpn: "WWPN",
  "port-type-string": "端口角色",
  "port-type": "端口类型码",
  "trunk-port-enabled": "Trunk 设置码",
  "pod-license-status": "POD 授权",
  "pod-license-state": "POD 状态",
  "operational-status": "运行状态码",
  "fabric-port-name": "Fabric 端口 WWPN",
  "port-index": "登录端口 Index",
  domain: "Domain ID",
  address: "FC 地址",
  speed: "协商速率 (Gbit/s)",
  blade_model: "刀片型号",
  rx: "Rx (dBm)",
  tx: "Tx (dBm)",
  temperature: "温度 (°C)",
  wavelength: "波长 (nm)",
  crc: "CRC 错误",
  discard: "丢弃帧",
  resets: "链路重置",
  server: "服务器",
  hba: "HBA 卡 / 槽位",
  storage: "存储阵列",
  controller: "控制器",
  connector: "对端端口",
  note: "备注",
  state: "端口状态",
  "physical-states": "物理状态",
  "physical-state": "物理状态",
  type: "端口类型",
  role: "角色",
  port: "本机端口",
  login: "接入方式",
}
export function attributeLabel(key: string) {
  return fields[key] ?? key
}

function Editor({ device, row, initial, close }: Props & { close: () => void }) {
  const rows = device.san?.objects ?? []
  const base = row ?? initial ?? {}
  const last = rows.at(-1)
  const [kind, setKind] = useState<Kind>((base.kind as Kind) ?? "port")
  const [context, setContext] = useState(base.context ?? last?.context ?? "")
  const [fid, setFID] = useState(String(base.fid ?? (base.context ? undefined : last?.fid) ?? ""))
  const [name, setName] = useState(base.name ?? "")
  const [attrs, setAttrs] = useState<Record<string, string>>(base.attributes ?? {})
  const stateField =
    ["physical-states", "physical-state", "state", "State", "状态"].find((k) =>
      Object.hasOwn(attrs, k),
    ) ?? "physical-states"
  const [members, setMembers] = useState(
    row?.kind === "active_config" ? activeText(row, rows) : (row?.members.join("; ") ?? ""),
  )
  const [mapping, setMapping] = useState(row?.members ?? [])
  const [error, setError] = useState("")
  const client = useQueryClient()
  const confirm = useConfirm()
  const save = useMutation({
    mutationFn: (objects: Row[]) =>
      assetsService.saveSAN(
        device.id,
        device.san?.version ?? 0,
        objects,
        createIdempotencyKey("san"),
      ),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: queryKeys.assetDevice(device.id) })
      notify.success("SAN 台账已更新")
      close()
    },
    onError: (err) => {
      setError(getErrorMessage(err))
      notify.apiError(err, "台账保存失败")
    },
  })
  const draft: Row = {
    kind,
    context: context.trim(),
    fid: fid ? Number(fid) : undefined,
    name: name.trim(),
    members: [],
    attributes: Object.fromEntries(
      Object.entries(attrs)
        .map(([k, v]) => [k, v.trim()])
        .filter(([, v]) => v),
    ),
  }
  const scoped = rows.filter((r) => scope(r) === scope(draft))
  const remaining = rows.filter(
    (r) =>
      r !== row &&
      !(row?.kind === "active_config" && r.kind === "effective_zone" && scope(r) === scope(row)),
  )
  const options = (type: string) => scoped.filter((r) => r.kind === type).map((r) => r.name)
  function submit() {
    setError("")
    if (!draft.context || !draft.name) return setError("请填写 Fabric 标识和名称。")
    if (kind === "active_config") {
      if (remaining.some((r) => r.kind === kind && scope(r) === scope(draft)))
        return setError("此范围已有 Active Config，请编辑原记录。")
      try {
        save.mutate([...remaining, ...parseActive(draft, members)])
      } catch (e) {
        setError(e instanceof Error ? e.message : "请核对生效成员")
      }
      return
    }
    if (["zone", "alias", "defined_config"].includes(kind))
      draft.members = members.split(/[;；\s]+/).filter(Boolean)
    if (kind === "mapping") draft.members = mapping.map((m) => m.trim())
    if (kind === "endpoint" && draft.attributes) {
      const values = draft.attributes
      if (attrs.role !== "initiator") {
        delete values.server
        delete values.hba
      }
      if (attrs.role !== "target") {
        delete values.storage
        delete values.controller
      }
    }
    if (kind === "endpoint" && !attrs.role) return setError("请选择对端角色，未知时可选待确认。")
    save.mutate([...remaining, draft])
  }
  function loadDefined() {
    const cfg = scoped.find((r) => r.kind === "defined_config" && r.name === draft.name)
    if (!cfg) return setError("请先选择本范围已登记的 Defined Config，或手工填写生效成员。")
    const lines = cfg.members.map((m) => {
      const zone = scoped.find((r) => r.kind === "zone" && r.name === m)
      return m + " = " + (zone ? expandZone(zone, scoped).join("; ") : "")
    })
    setMembers(lines.join("\n"))
    setError("")
  }
  function field(key: string, choices?: string[]) {
    const label = attributeLabel(key)
    return (
      <label key={key} className="col-span-6 min-w-0 space-y-1">
        {label}
        {choices ? (() => {
          const choiceLabels: Record<string, string> = {
            online: "Online · 在线",
            offline: "Offline · 离线",
            no_module: "No_Module · 未插模块",
            no_light: "No_Light · 无光",
            disabled: "Disabled · 禁用",
            faulty: "Faulty · 故障",
            initiator: "主机 Initiator",
            target: "存储 Target",
            unknown: "待确认",
          }
          const emptyLabel = key === "port" ? "远端 / 未定位" : "请选择"
          const current =
            key === stateField
              ? (attrs[key]?.toLowerCase().replace(/[- ]+/g, "_") ?? "")
              : (attrs[key] ?? "")
          const items = [
            { value: "__empty__", label: emptyLabel },
            ...choices.map((value) => ({ value, label: choiceLabels[value] ?? value })),
          ]
          return (
            <Select
              items={items}
              value={current === "" ? "__empty__" : current}
              onValueChange={(next) =>
                setAttrs({ ...attrs, [key]: !next || next === "__empty__" ? "" : next })
              }
            >
              <SelectTrigger className="w-full">
                <SelectValue placeholder={emptyLabel} />
              </SelectTrigger>
              <SelectContent>
                {items.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )
        })() : (
          <Input
            value={attrs[key] ?? ""}
            onChange={(e) => setAttrs({ ...attrs, [key]: e.target.value })}
          />
        )}
      </label>
    )
  }
  const entry =
    kind === "port"
      ? "端口号 / Slot/Port"
      : kind === "endpoint"
        ? "WWPN"
        : kind === "mapping"
          ? "卷 / LUN"
          : kinds[kind] + " 名称"
  const memberKind = kind === "defined_config" ? "zone" : kind === "zone" ? "alias" : "endpoint"
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) close()
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {row ? "编辑" : "登记"}
            {kinds[kind]}
          </DialogTitle>
          <DialogDescription>仅更新本机手工台账，不会向交换机下发配置。</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
          className="space-y-4"
        >
          <fieldset
            disabled={save.isPending}
            className="grid min-w-0 grid-cols-12 gap-3 text-xs font-medium"
          >
            {!base.kind && (
              <label className="col-span-12 space-y-1">
                记录类型
                <Select
                  items={Object.entries(kinds)
                    .filter(([k]) => k !== "effective_zone" && k !== "fabric")
                    .map(([k, v]) => ({ value: k, label: v }))}
                  value={kind}
                  onValueChange={(next) => {
                    if (!next) return
                    setKind(next as Kind)
                    setName("")
                    setMembers("")
                    setMapping([])
                    setAttrs({})
                    setError("")
                  }}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(kinds)
                      .filter(([k]) => k !== "effective_zone" && k !== "fabric")
                      .map(([k, v]) => (
                        <SelectItem key={k} value={k}>
                          {v}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </label>
            )}
            <label className="col-span-8 space-y-1">
              Fabric 标识
              <Input
                required
                placeholder="如 SAN_A"
                list="san-fabrics"
                value={context}
                onChange={(e) => setContext(e.target.value)}
              />
            </label>
            <datalist id="san-fabrics">
              {[...new Set(rows.map((r) => r.context))].map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
            <label className="col-span-4 space-y-1">
              FID
              <Input
                type="number"
                min={1}
                max={128}
                value={fid}
                placeholder="可选"
                onChange={(e) => setFID(e.target.value)}
              />
            </label>
            <label className="col-span-12 space-y-1">
              {entry}
              <Input
                required
                readOnly={!!initial?.name && kind === "port"}
                value={name}
                list={kind === "active_config" ? "defined-configs" : undefined}
                placeholder={
                  kind === "port"
                    ? "如 12 或 3/12"
                    : kind === "endpoint"
                      ? "10:00:00:00:00:00:00:01"
                      : undefined
                }
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {kind === "port" && (
              <>
                {field("index")}
                {field("domain")}
                {field(stateField, [
                  "online",
                  "offline",
                  "no_module",
                  "no_light",
                  "disabled",
                  "faulty",
                ])}
                {field("type", ["F_Port", "E_Port", "EX_Port", "G_Port", "U_Port", "D_Port"])}
                {field("speed")}
                {field("address")}
                {name.includes("/") && field("blade_model")}
                <details className="col-span-12">
                  <summary className="cursor-pointer py-2 text-primary">光功率与错误计数</summary>
                  <div className="grid grid-cols-12 gap-3">
                    {["rx", "tx", "temperature", "wavelength", "crc", "discard", "resets"].map(
                      (k) => field(k),
                    )}
                  </div>
                </details>
              </>
            )}
            {kind === "endpoint" && (
              <>
                {field("port", options("port"))}
                {field("role", ["initiator", "target", "unknown"])}
                {field("login", ["物理", "NPIV"])}
                {field("connector")}
                {attrs.role === "target" ? (
                  <>
                    {field("storage")}
                    {field("controller")}
                  </>
                ) : attrs.role === "initiator" ? (
                  <>
                    {field("server")}
                    {field("hba")}
                  </>
                ) : null}
              </>
            )}
            {kind === "mapping" &&
              ["initiator", "target"].map((role, i) => (
                <label key={role} className="col-span-12 space-y-1">
                  {i ? "存储" : "主机"} WWPN
                  <Select
                    required
                    items={[
                      { value: "__empty__", label: "选择已登记对端" },
                      ...scoped
                        .filter((r) => r.kind === "endpoint" && r.attributes?.role === role)
                        .map((r) => ({
                          value: r.name,
                          label: `${r.name} · ${r.attributes?.server || r.attributes?.storage}`,
                        })),
                    ]}
                    value={mapping[i] ? mapping[i] : "__empty__"}
                    onValueChange={(nextVal) => {
                      const next = [...mapping]
                      next[i] = !nextVal || nextVal === "__empty__" ? "" : nextVal
                      setMapping(next)
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="选择已登记对端" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__empty__">选择已登记对端</SelectItem>
                      {scoped
                        .filter((r) => r.kind === "endpoint" && r.attributes?.role === role)
                        .map((r) => (
                          <SelectItem key={r.name} value={r.name}>
                            {r.name} · {r.attributes?.server || r.attributes?.storage}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </label>
              ))}
            {["defined_config", "zone", "alias"].includes(kind) && (
              <div className="col-span-12 space-y-2">
                <label className="space-y-1">
                  {kind === "defined_config"
                    ? "Zone 名"
                    : kind === "zone"
                      ? "Alias、WWPN 或 Domain,Index"
                      : "WWPN 或 Domain,Index"}
                  （分号或换行分隔）
                  <Textarea value={members} onChange={(e) => setMembers(e.target.value)} />
                </label>
                {options(memberKind).length > 0 && (
                  <Select
                    items={[
                      { value: "__empty__", label: "添加已登记成员" },
                      ...options(memberKind).map((m) => ({ value: m, label: m })),
                    ]}
                    value="__empty__"
                    onValueChange={(nextVal) => {
                      if (!nextVal || nextVal === "__empty__") return
                      setMembers([members, nextVal].filter(Boolean).join("; "))
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="添加已登记成员" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__empty__">添加已登记成员</SelectItem>
                      {options(memberKind).map((m) => (
                        <SelectItem value={m} key={m}>
                          {m}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            )}
            {kind === "active_config" && (
              <div className="col-span-12 space-y-2">
                <datalist id="defined-configs">
                  {options("defined_config").map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
                <label className="space-y-1">
                  已核对的生效 Zone（每行一个，展开 Alias）
                  <Textarea
                    className="min-h-28 font-mono"
                    required
                    placeholder="zone_db = 1000000000000001; 5000000000000002"
                    value={members}
                    onChange={(e) => setMembers(e.target.value)}
                  />
                </label>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  disabled={!!members.trim()}
                  onClick={loadDefined}
                >
                  从同名定义展开，供核对
                </Button>
                <p className="text-muted-foreground">
                  请按设备实际生效配置核对后保存。后续修改定义不会自动更新此记录。
                </p>
              </div>
            )}
          </fieldset>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            {row && (
              <Button
                type="button"
                variant="ghost"
                className="text-destructive sm:mr-auto"
                disabled={save.isPending}
                onClick={async () => {
                  if (
                    await confirm({
                      title: "删除台账记录？",
                      description: "将删除 " + row.name + " 的手工记录。",
                      tone: "destructive",
                    })
                  )
                    save.mutate(remaining)
                }}
              >
                删除记录
              </Button>
            )}
            <Button type="button" variant="outline" disabled={save.isPending} onClick={close}>
              取消
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? "保存中…" : "保存记录"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
