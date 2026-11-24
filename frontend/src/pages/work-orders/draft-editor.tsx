import type { RowSelectionState } from "@tanstack/react-table"
import { useCallback, useMemo, useState } from "react"
import { Cable, Cpu, ListPlus, Server, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { useConfirm } from "@/components/common/confirm-dialog"
import { apiErrorBody, getErrorMessage, getErrorStatus } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import {
  mountOrderLimit,
  mountsService,
  workOrderKinds,
  type MountDeviceOption,
  type MountIssue,
  type MountOrder,
  type MountPlanItem,
  type WorkOrderKind,
  type WorkOrderOptions,
} from "@/services/work-orders"
import { MountDevicePicker } from "./device-picker"
import { AddressPlanDialog, RackPlanDialog } from "./bulk-planning-dialogs"
import { useMountCommand } from "./mount-query"
import { MountPlanTable } from "./plan-table"
import { WorkOptionsEditor, WorkPartDialog } from "./work-plan-fields"

export function mountIssuesOf(error: unknown): MountIssue[] {
  const data = apiErrorBody(error)?.data as { issues?: MountIssue[] } | undefined
  return Array.isArray(data?.issues) ? data.issues : []
}

function mountItem(device: MountDeviceOption): MountPlanItem {
  return {
    device_id: device.device_id,
    asset_code: device.asset_code,
    serial_number: device.serial_number,
    model_name: device.model_name,
    source_location: device.location_path,
    height_u: device.height_u,
    rack_id: null,
    start_unit: 0,
    rack_path: "",
    addresses: [],
  }
}

function draftFields(
  title: string,
  notes: string,
  items: MountPlanItem[],
  kind: WorkOrderKind,
  options: WorkOrderOptions,
) {
  return {
    kind: kind === "mount" ? undefined : kind,
    change_options: kind === "mount" ? undefined : options,
    title: title.trim(),
    notes: notes.trim(),
    items: items.map(({ device_id, rack_id, start_unit, addresses, parts }) => ({
      device_id,
      rack_id,
      start_unit,
      parts: parts?.length ? parts : undefined,
      addresses: addresses.map(({ subnet_id, address, role, port }) => ({
        subnet_id,
        address,
        role,
        port,
      })),
    })),
  }
}

export function MountDraftEditor({
  original,
  initialItems,
  initialKind = "mount",
  canSubmit,
  onSaved,
  onReload,
}: {
  original?: MountOrder
  initialItems?: MountPlanItem[]
  initialKind?: WorkOrderKind
  canSubmit: boolean
  onSaved: (order: MountOrder) => void
  onReload?: () => void
}) {
  const confirm = useConfirm()
  const kind = original?.kind ?? initialKind
  const mounting = kind === "mount"
  const command = useMountCommand()
  const [saved, setSaved] = useState(original)
  const [title, setTitle] = useState(
    original?.title ??
      (initialItems?.length ? workOrderKinds[kind] + " · " + initialItems.length + " 台" : ""),
  )
  const [notes, setNotes] = useState(original?.notes ?? "")
  const [items, setItems] = useState<MountPlanItem[]>(original?.items ?? initialItems ?? [])
  const [options, setOptions] = useState<WorkOrderOptions>(original?.change_options ?? {})
  const [selection, setSelection] = useState<RowSelectionState>({})
  const [dialog, setDialog] = useState<"devices" | "rack" | "ip" | "parts" | null>(null)
  const [issues, setIssues] = useState<MountIssue[]>([])
  const [error, setError] = useState("")
  const [versionConflict, setVersionConflict] = useState(false)
  const [busy, setBusy] = useState(false)
  const selected = useMemo(
    () => new Set(Object.keys(selection).filter((id) => selection[id])),
    [selection],
  )
  const included = useMemo(() => new Set(items.map((item) => item.device_id)), [items])
  const selectedDevice =
    selected.size === 1 ? items.find((item) => selected.has(item.device_id)) : undefined
  const stale = !!original && !!saved && original.version > saved.version

  const removeAddress = useCallback((device: string, index: number) => {
    setItems((current) =>
      current.map((item) =>
        item.device_id === device
          ? { ...item, addresses: item.addresses.filter((_, i) => i !== index) }
          : item,
      ),
    )
    setIssues([])
  }, [])

  function applyPlan(next: MountPlanItem[]) {
    setItems(next)
    setDialog(null)
    setIssues([])
    setError("")
  }

  async function save(intent: "save" | "check" | "submit") {
    if (!title.trim() || !items.length) return
    setBusy(true)
    setError("")
    setIssues([])
    setVersionConflict(false)
    try {
      const draft = draftFields(title, notes, items, kind, options)
      let updated = saved
      if (
        !updated ||
        !mounting ||
        JSON.stringify(draft) !==
          JSON.stringify(
            draftFields(
              updated.title,
              updated.notes,
              updated.items,
              kind,
              updated.change_options ?? {},
            ),
          )
      ) {
        updated = await command.mutateAsync({
          id: saved?.id,
          action: saved ? "update" : "create",
          input: { ...draft, expected_version: saved?.version },
        })
        setSaved(updated)
        setItems(updated.items)
        setOptions(updated.change_options ?? options)
      }
      if (intent === "check") {
        const response = await mountsService.preview(updated.id)
        setIssues(response.data)
        if (!response.data.length) notify.success("计划检查通过")
        else setError("草稿已保存，请处理设备清单中的问题。")
      } else if (intent === "submit") {
        updated = await command.mutateAsync({
          id: updated.id,
          action: "submit",
          input: { expected_version: updated.version },
        })
        notify.success("已提交审批")
      } else {
        notify.success("工单草稿已保存")
      }
      onSaved(updated)
    } catch (cause) {
      setError(getErrorMessage(cause, "工单操作失败，请重试"))
      const conflicts = mountIssuesOf(cause)
      setIssues(conflicts)
      setVersionConflict(getErrorStatus(cause) === 409 && !conflicts.length)
    } finally {
      setBusy(false)
    }
  }

  async function reload() {
    if (
      !original ||
      !(await confirm({
        title: "载入当前草稿",
        description: "载入服务器版本会丢弃本页尚未保存的编辑。",
        confirmText: "载入",
      }))
    )
      return
    setTitle(original.title)
    setNotes(original.notes)
    setSaved(original)
    setOptions(original.change_options ?? {})
    setVersionConflict(false)
    applyPlan(original.items)
    setSelection({})
  }

  return (
    <section className="space-y-4">
      <div className="grid grid-cols-12 gap-4 rounded-lg border bg-card p-4">
        <div className="col-span-12 space-y-1.5 md:col-span-5">
          <Label htmlFor="mount-title">工单名称</Label>
          <Input
            id="mount-title"
            autoComplete="off"
            maxLength={128}
            value={title}
            placeholder={workOrderKinds[kind]}
            disabled={busy}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>
        <div className="col-span-12 space-y-1.5 md:col-span-7">
          <Label htmlFor="mount-notes">作业说明（选填）</Label>
          <Textarea
            id="mount-notes"
            rows={2}
            maxLength={2048}
            value={notes}
            disabled={busy}
            placeholder="填写作业窗口、现场联系人或其他安排"
            onChange={(event) => setNotes(event.target.value)}
          />
        </div>
      </div>

      <WorkOptionsEditor kind={kind} value={options} onChange={setOptions} disabled={busy} />

      <MountPlanTable
        kind={kind}
        items={items}
        issues={issues}
        busy={busy}
        selection={selection}
        onSelect={setSelection}
        onRemoveAddress={busy ? undefined : removeAddress}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {mounting && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || !selected.size}
                onClick={() => setDialog("rack")}
              >
                <Server />排 U 位
              </Button>
            )}
            {(mounting || kind === "management_ip") && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || !selected.size}
                onClick={() => setDialog("ip")}
              >
                <Cable />
                {mounting ? "分配 IP" : "规划新管理 IP"}
              </Button>
            )}
            {kind === "configuration" && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || !selectedDevice}
                onClick={() => setDialog("parts")}
              >
                <Cpu />
                规划所选设备组件
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || !selected.size}
              onClick={() => {
                applyPlan(items.filter((item) => !selected.has(item.device_id)))
                setSelection({})
              }}
            >
              <Trash2 />
              移出清单
            </Button>
            {mounting && (
              <Button
                type="button"
                size="sm"
                disabled={busy || items.length >= mountOrderLimit}
                onClick={() => setDialog("devices")}
              >
                <ListPlus />
                添加设备
              </Button>
            )}
          </div>
        }
      />

      {stale && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-destructive" role="alert">
          草稿已被其他操作更新。本页编辑仍可查看。
          <Button variant="outline" size="sm" onClick={() => void reload()}>
            载入服务器版本
          </Button>
        </div>
      )}
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          {error}
          {versionConflict && onReload && !stale && (
            <Button size="sm" variant="outline" onClick={onReload}>
              检查服务器版本
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant={original ? "outline" : "default"}
          disabled={busy || stale || !title.trim() || !items.length}
          onClick={() => void save("save")}
        >
          保存草稿
        </Button>
        {original && (
          <>
            <Button
              variant="outline"
              disabled={busy || stale || !title.trim() || !items.length}
              onClick={() => void save("check")}
            >
              保存并检查计划
            </Button>
            {canSubmit && (
              <Button
                disabled={busy || stale || !title.trim() || !items.length}
                onClick={() => void save("submit")}
              >
                保存并提交审批
              </Button>
            )}
          </>
        )}
      </div>

      {dialog === "devices" && (
        <MountDevicePicker
          included={included}
          capacity={mountOrderLimit - items.length}
          onClose={() => setDialog(null)}
          onAdd={(devices) => applyPlan([...items, ...devices.map(mountItem)])}
        />
      )}
      {dialog === "rack" && (
        <RackPlanDialog
          selected={selected}
          items={items}
          onApply={applyPlan}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "ip" && (
        <AddressPlanDialog
          managementOnly={kind === "management_ip"}
          selected={selected}
          items={items}
          onApply={applyPlan}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "parts" && selectedDevice && (
        <WorkPartDialog
          item={selectedDevice}
          otherParts={
            new Set(
              items
                .filter((item) => item.device_id !== selectedDevice.device_id)
                .flatMap((item) => (item.parts ?? []).map(({ part_id }) => part_id)),
            )
          }
          onApply={(parts) =>
            applyPlan(
              items.map((item) =>
                item.device_id === selectedDevice.device_id ? { ...item, parts } : item,
              ),
            )
          }
          onClose={() => setDialog(null)}
        />
      )}
    </section>
  )
}
