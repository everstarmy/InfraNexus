import { useId, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { AssetLocationPicker } from "@/components/receiving/asset-location-picker"
import { SearchPicker } from "@/components/receiving/search-picker"
import { WarrantyFields } from "@/components/receiving/warranty-fields"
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
import { Label } from "@/components/ui/label"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import {
  mountsService,
  type MountPlanItem,
  type WorkOrderKind,
  type WorkOrderOptions,
  type WorkPartChange,
} from "@/services/work-orders"
import { mountQueries } from "./mount-query"

export function WorkOptionsEditor({
  kind,
  value,
  onChange,
  disabled,
}: {
  kind: WorkOrderKind
  value: WorkOrderOptions
  onChange: (options: WorkOrderOptions) => void
  disabled: boolean
}) {
  if (kind === "warranty") {
    const terms = value.warranty
    return (
      <WarrantyFields
        value={
          terms?.start_date != null
            ? { ...terms, months: undefined }
            : terms?.months != null
              ? terms
              : {}
        }
        onChange={(warranty) => onChange({ warranty })}
        monthsLabel="从本工单验收日计算"
        datesLabel="指定起止日期"
        disabled={disabled}
      />
    )
  }
  if (kind !== "configuration" && kind !== "offboard") return null
  return (
    <fieldset className="space-y-2 rounded-lg border p-3">
      <legend className="px-1 text-sm font-medium">
        {kind === "offboard" ? "下线后的入库位置" : "拆除组件的回库位置"}
      </legend>
      <AssetLocationPicker
        value={value.destination ?? null}
        onChange={(destination) => onChange({ destination: destination ?? undefined })}
        idPrefix="work-destination"
        disabled={disabled}
        allowClear
      />
    </fieldset>
  )
}

export function WorkOptionsSummary({ options }: { options?: WorkOrderOptions }) {
  const terms = options?.warranty
  const location = options?.destination?.path
  if (!terms && !location) return null
  return (
    <dl className="flex flex-wrap gap-4 rounded-lg border bg-card p-3 text-sm">
      {terms && (
        <div>
          <dt className="text-xs text-muted-foreground">维保期限</dt>
          <dd>
            {terms.start_date
              ? terms.start_date + " 至 " + terms.end_date
              : "自验收日计算 " + terms.months + " 个月"}
          </dd>
          {terms.provider && <dd>{terms.provider}</dd>}
        </div>
      )}
      {location && (
        <div>
          <dt className="text-xs text-muted-foreground">目标库位</dt>
          <dd>{location}</dd>
        </div>
      )}
    </dl>
  )
}

export function WorkPartDialog({
  item,
  otherParts,
  onApply,
  onClose,
}: {
  item: MountPlanItem
  otherParts: Set<string>
  onApply: (parts: WorkPartChange[]) => void
  onClose: () => void
}) {
  const modeId = useId()
  const [parts, setParts] = useState(item.parts ?? [])
  const [operation, setOperation] = useState<WorkPartChange["operation"]>("remove")
  const [search, setSearch] = useState("")
  const term = useDebouncedValue(search.trim(), 250)
  const params = { search: term || undefined, page_size: 100 }
  const device = operation === "remove" ? item.device_id : null
  const choices = useQuery({
    queryKey: mountQueries.options("parts", [device, params]),
    queryFn: ({ signal }) => mountsService.parts(device, params, signal),
  })
  const active = new Set([...otherParts, ...parts.map(({ part_id }) => part_id)])
  const options = (choices.data?.data.items ?? [])
    .filter(({ id }) => !active.has(id))
    .map((part) => ({
      id: part.id,
      label: part.name + " · " + (part.serial_number || part.internal_code),
      detail: part.slot_key,
    }))
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>调整装机组件</DialogTitle>
          <DialogDescription>
            {item.asset_code} · {item.serial_number}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor={modeId}>组件操作</Label>
          <NativeSelect
            id={modeId}
            className="w-full"
            value={operation}
            onChange={(event) => {
              setOperation(event.target.value as WorkPartChange["operation"])
              setSearch("")
            }}
          >
            <NativeSelectOption value="remove">拆除在位组件</NativeSelectOption>
            <NativeSelectOption value="install">安装在库组件</NativeSelectOption>
          </NativeSelect>
          <SearchPicker
            label="按组件名称、编码或序列号选择"
            options={options}
            search={search}
            onSearch={setSearch}
            onSelect={(id) => {
              const choice = options.find((option) => option.id === id)
              if (choice)
                setParts((current) => [...current, { part_id: id, operation, label: choice.label }])
              setSearch("")
            }}
            message={
              choices.isPending ? (
                <p className="p-3 text-sm">读取组件…</p>
              ) : choices.isError ? (
                <Button variant="ghost" onClick={() => void choices.refetch()}>
                  组件加载失败，重试
                </Button>
              ) : undefined
            }
          />
        </div>
        {parts.length > 0 && (
          <ul className="divide-y rounded-lg border">
            {parts.map((part) => (
              <li key={part.part_id} className="space-y-2 p-2">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="break-words text-sm">
                    {part.operation === "remove" ? "拆除 " : "安装 "}
                    {part.label || part.part_id}
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      setParts((current) =>
                        current.filter(({ part_id }) => part_id !== part.part_id),
                      )
                    }
                  >
                    移除计划项
                  </Button>
                </div>
                {part.operation === "install" && (
                  <label className="block space-y-1 text-xs">
                    安装槽位（可选）
                    <Input
                      maxLength={64}
                      value={part.slot_key ?? ""}
                      onChange={(event) =>
                        setParts((current) =>
                          current.map((entry) =>
                            entry.part_id === part.part_id
                              ? { ...entry, slot_key: event.target.value }
                              : entry,
                          ),
                        )
                      }
                    />
                  </label>
                )}
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button type="button" onClick={() => onApply(parts)}>
            应用组件计划
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
