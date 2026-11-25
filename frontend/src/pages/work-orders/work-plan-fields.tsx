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
import type { Warranty as WarrantyTerms } from "@/services/procurement"
import type { AssetLocation as AssetLocationDTO } from "@/services/receiving-metadata"
import { mountsService, type WorkPartChange } from "@/services/work-orders"
import { mountQueries } from "./mount-query"

export function DestinationField({
  value,
  onChange,
  disabled,
  label = "回库库房 / 库位",
}: {
  value?: AssetLocationDTO | null
  onChange: (next?: AssetLocationDTO) => void
  disabled?: boolean
  label?: string
}) {
  return (
    <div className="space-y-1.5 rounded-lg border p-3">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <AssetLocationPicker
        value={value ? { warehouse_id: value.warehouse_id, bin_id: value.bin_id ?? null } : null}
        onChange={(next) =>
          onChange(
            next?.warehouse_id
              ? { warehouse_id: next.warehouse_id, bin_id: next.bin_id ?? null }
              : undefined,
          )
        }
        disabled={disabled}
        allowClear
      />
    </div>
  )
}

export function WarrantyTermsEditor({
  value,
  onChange,
  disabled,
}: {
  value: WarrantyTerms
  onChange: (next: WarrantyTerms) => void
  disabled?: boolean
}) {
  return (
    <WarrantyFields
      value={value}
      onChange={(next) =>
        onChange({
          months: next.months ?? 0,
          start_date: next.start_date ?? null,
          end_date: next.end_date ?? null,
          provider: next.provider ?? "",
        })
      }
      disabled={disabled}
    />
  )
}

export function WorkPartDialog({
  deviceId,
  assetCode,
  initialParts,
  otherParts,
  onApply,
  onClose,
}: {
  deviceId: string
  assetCode: string
  initialParts: WorkPartChange[]
  otherParts: Set<string>
  onApply: (parts: WorkPartChange[]) => void
  onClose: () => void
}) {
  const selectId = useId()
  const [parts, setParts] = useState<WorkPartChange[]>(initialParts)
  const [operation, setOperation] = useState<WorkPartChange["operation"]>("remove")
  const [search, setSearch] = useState("")
  const term = useDebouncedValue(search.trim(), 250)
  const params = { search: term || undefined, page_size: 100 }
  const choices = useQuery({
    queryKey: mountQueries.options(operation === "remove" ? "device-parts" : "stock-parts", {
      deviceId: operation === "remove" ? deviceId : "",
      ...params,
    }),
    queryFn: ({ signal }) =>
      mountsService.parts(operation === "remove" ? deviceId : undefined, params, signal),
  })
  const picked = new Set(parts.map(({ part_id }) => part_id))
  const options = (choices.data?.data.items ?? [])
    .filter((option) => !picked.has(option.id) && !otherParts.has(option.id))
    .map((option) => ({
      id: option.id,
      label: [
        option.internal_code,
        option.model_name,
        option.serial_number || undefined,
        option.slot_key || option.custody_path || undefined,
      ]
        .filter(Boolean)
        .join(" · "),
    }))

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>配置变更 · {assetCode}</DialogTitle>
          <DialogDescription>选择要拆除的在位组件或要安装的在库组件。</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Label htmlFor={selectId}>操作</Label>
          <NativeSelect
            id={selectId}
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
