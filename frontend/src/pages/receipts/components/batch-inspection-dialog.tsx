import { useState } from "react"
import { useMutation } from "@tanstack/react-query"
import { AssetLocationPicker } from "@/components/receiving/asset-location-picker"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { getErrorMessage, isVersionConflict } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import { receiptsService, type ReceiptItemDTO } from "@/services/receipts"
import { toLocationInput, type AssetLocationInput } from "@/services/receiving-metadata"

export function InspectionFields({ name, note, disabled, onChange }: {
  name: string
  note: string
  disabled: boolean
  onChange: (change: { inspector_name?: string; inspection_note?: string }) => void
}) {
  return (
    <div className="grid grid-cols-12 gap-3">
      <Label className="col-span-12 grid content-start gap-1.5 text-xs sm:col-span-4">
        现场验收人
        <Input value={name} disabled={disabled} maxLength={128} placeholder="姓名"
          onChange={e => onChange({ inspector_name: e.target.value })} />
      </Label>
      <Label className="col-span-12 grid gap-1.5 text-xs sm:col-span-8">
        验收备注
        <Textarea rows={2} className="min-h-8" value={note} disabled={disabled}
          placeholder="可填写本批共同的验收说明" maxLength={1024}
          onChange={e => onChange({ inspection_note: e.target.value })} />
      </Label>
    </div>
  )
}

export function BatchInspectionDialog({ receiptId, version, pending, labels, models, source, onClose, onSaved, onConflict }: {
  receiptId: string
  version: number
  pending: ReceiptItemDTO[]
  labels: Map<string, string>
  models: Map<string, string>
  source: ReceiptItemDTO | null
  onClose: () => void
  onSaved: (version: number) => Promise<void>
  onConflict: (error: unknown) => void
}) {
  const [snapshot] = useState(() => ({ version, pending }))
  const [selected, setSelected] = useState(() => new Set(snapshot.pending.map(item => item.id)))
  const [location, setLocation] = useState<AssetLocationInput | null>(null)
  const [fields, setFields] = useState({ inspector_name: "", inspection_note: "" })
  const name = fields.inspector_name.trim()
  const note = fields.inspection_note.trim()
  const targets = snapshot.pending.filter(item => selected.has(item.id) && (
    (location && !item.location) || (name && !item.inspector_name) || (note && !item.inspection_note)
  ))
  const save = useMutation({
    mutationFn: () => receiptsService.fillPendingItems(receiptId, {
      expected_version: snapshot.version,
      item_ids: targets.map(item => item.id),
      location,
      inspector_name: name,
      inspection_note: note,
    }),
    onSuccess: async ({ data }) => {
      await onSaved(data.receipt_version)
      notify.success(`已为 ${data.items.length} 台设备补齐共同信息`)
      onClose()
    },
    onError: err => {
      if (isVersionConflict(err)) {
        onClose()
        onConflict(err)
      }
    },
  })

  return (
    <Dialog open onOpenChange={open => { if (!open && !save.isPending) onClose() }}>
      <DialogContent data-receipt-batch className="max-h-[92dvh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl" showCloseButton={!save.isPending}>
        <DialogHeader>
          <DialogTitle>批量填写验收信息</DialogTitle>
          <DialogDescription>仅填充所选待验设备的空白项。验收判定、配置和照片需逐台核对。</DialogDescription>
        </DialogHeader>
        <div className="-mx-1 space-y-4 overflow-y-auto overscroll-contain px-1 pb-1">
          {source && (source.location || source.inspector_name || source.inspection_note) && source.inspection_result !== "reject" && (
            <Button variant="outline" className="justify-self-start" disabled={save.isPending}
              onClick={() => {
                setLocation(toLocationInput(source.location))
                setFields({ inspector_name: source.inspector_name ?? "", inspection_note: source.inspection_note ?? "" })
              }}>使用当前设备的信息</Button>
          )}
          <AssetLocationPicker value={location} onChange={setLocation} disabled={save.isPending} idPrefix="batch" allowClear />
          <InspectionFields name={fields.inspector_name} note={fields.inspection_note} disabled={save.isPending}
            onChange={change => setFields(prev => ({ ...prev, ...change }))} />
          <div className="space-y-1">
            <label className="flex items-center gap-2 py-2 text-sm font-medium">
              <Checkbox checked={selected.size === snapshot.pending.length} disabled={save.isPending}
                indeterminate={selected.size > 0 && selected.size < snapshot.pending.length}
                onCheckedChange={checked => setSelected(new Set(checked ? snapshot.pending.map(item => item.id) : []))} />
              全选待验设备（{selected.size} / {snapshot.pending.length}）
            </label>
            <div className="divide-y rounded-lg border">
              {snapshot.pending.map(item => (
                <label key={item.id} className="flex items-center gap-3 px-3 py-2 text-sm hover:bg-muted/50">
                  <Checkbox checked={selected.has(item.id)} disabled={save.isPending}
                    onCheckedChange={checked => setSelected(previous => {
                      const next = new Set(previous)
                      if (checked) next.add(item.id)
                      else next.delete(item.id)
                      return next
                    })} />
                  <span className="min-w-0 flex-1 wrap-anywhere">
                    {labels.get(item.id)}
                    <span className="block text-xs text-muted-foreground">{models.get(item.device_model_revision_id) ?? item.device_model_revision_id}</span>
                  </span>
                  <span className="text-xs text-muted-foreground">{item.location?.warehouse_name ?? "未选库房"}</span>
                </label>
              ))}
            </div>
          </div>
        </div>
        <DialogFooter className="flex-row flex-wrap justify-end">
          {save.isError && <p role="alert" className="w-full text-sm text-destructive">{getErrorMessage(save.error, "批量填写失败，请重试")}</p>}
          <Button variant="outline" disabled={save.isPending} onClick={onClose}>取消</Button>
          <Button disabled={!targets.length || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "保存中…" : `应用到 ${targets.length} 台`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
