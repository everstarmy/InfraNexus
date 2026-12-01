import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogFooter,
} from "@/components/ui/dialog"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { getErrorMessage } from "@/lib/api-error"
import { warrantyLabel } from "@/lib/procurement"
import { notify } from "@/lib/notify"
import { queryKeys } from "@/lib/query-keys"
import { procurement, type ContractChoice } from "@/services/procurement"
import { createIdempotencyKey } from "@/services/receiving-metadata"
import type { AssetDeviceDTO } from "@/services/assets"

export function BulkContractLink({
  devices,
  close,
  maintenanceOnly = false,
  onLinked,
}: {
  maintenanceOnly?: boolean
  devices: AssetDeviceDTO[]
  close: () => void
  onLinked: () => void
}) {
  const [search, setSearch] = useState("")
  const term = useDebouncedValue(search.trim(), 250)
  const [page, setPage] = useState(1)
  const [selection, setSelection] = useState<{ contract: ContractChoice; key: string } | null>(null)
  const client = useQueryClient()
  const options = useQuery({
    queryKey: ["device-contract-choices", term, page, maintenanceOnly],
    queryFn: ({ signal }) => procurement.contractChoices(term, page, signal, maintenanceOnly ? "maintenance" : undefined),
  })
  const save = useMutation({
    mutationFn: (s: NonNullable<typeof selection>) =>
      procurement.linkDevices(
        s.contract,
        devices.map((d) => d.id),
        s.key,
      ),
    onSuccess: async ({ data }) => {
      notify.success(`新增关联 ${data.linked} 台，已有相同关联 ${data.existing} 台`)
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.assetDevicesAll }),
        client.invalidateQueries({ queryKey: ["work-orders", "options"] }),
      ])
      onLinked()
      close()
    },
  })
  const rows = options.data?.data
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) close()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>批量关联合同</DialogTitle>
          <DialogDescription>
            为已选的 {devices.length} 台设备关联同一份合同。维保周期优先取最新已确认的维保合同。
          </DialogDescription>
        </DialogHeader>
        <fieldset disabled={save.isPending} className="space-y-3">
          <Input
            aria-label="搜索合同"
            placeholder="输入合同号、采购单号或工单号"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setPage(1)
              setSelection(null)
            }}
          />
          {options.isError ? (
            <Button variant="outline" onClick={() => options.refetch()}>
              合同读取失败，重试
            </Button>
          ) : !rows ? (
            <p>正在读取合同…</p>
          ) : (
            <div className="max-h-64 overflow-y-auto space-y-2">
              {!rows.items.length && <p>没有匹配的合同</p>}
              {rows.items.map((c) => (
                <label
                  key={c.category + c.id}
                  className="flex items-start gap-2 rounded-md border p-2"
                >
                  <input
                    type="radio"
                    name="device-contract"
                    checked={
                      selection?.contract.id === c.id && selection.contract.category === c.category
                    }
                    onChange={() =>
                      setSelection({ contract: c, key: createIdempotencyKey("device-contract") })
                    }
                  />
                  <span>
                    {c.category === "purchase" ? "采购合同" : "维保合同"} ·{" "}
                    {c.number || "未登记合同号"} · {c.source_number}
                    <small className="block text-muted-foreground">
                      {c.category === "purchase" && !c.warranty.months && !c.warranty.start_date ? "历史合同无统一维保周期，仅登记关联" : warrantyLabel(c.warranty)}
                    </small>
                  </span>
                </label>
              ))}
            </div>
          )}
          {rows && rows.total > 10 && (
            <div className="flex items-center gap-3">
              <Button
                size="sm"
                variant="outline"
                disabled={page <= 1}
                onClick={() => {
                  setPage(page - 1)
                  setSelection(null)
                }}
              >
                上一页
              </Button>
              <span>
                {page} / {Math.ceil(rows.total / 10)}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={page * 10 >= rows.total}
                onClick={() => {
                  setPage(page + 1)
                  setSelection(null)
                }}
              >
                下一页
              </Button>
            </div>
          )}
        </fieldset>
        {save.isError && <p role="alert">{getErrorMessage(save.error)}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={save.isPending} onClick={close}>
            取消
          </Button>
          <Button
            disabled={!selection || save.isPending || term !== search.trim()}
            onClick={() => selection && save.mutate(selection)}
          >
            确认关联 {devices.length} 台
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
