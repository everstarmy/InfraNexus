import { useEffect, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { BarcodeScanButton } from "@/components/barcode-scanner"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { assetsService, type AssetDeviceCategory, type AssetDeviceDTO } from "@/services/assets"
import { exactDeviceMatches, parseDeviceLabel } from "./device-label"

type Props = { category?: AssetDeviceCategory; onOpen: (device: AssetDeviceDTO) => void }

export function DeviceScanButton({ category, onOpen }: Props) {
  const [raw, setRaw] = useState("")
  const label = parseDeviceLabel(raw, window.location.origin)
  const lookup = useQuery({
    queryKey: ["device-scan", category, raw],
    enabled: Boolean(label),
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      if (label?.id) {
        const { data } = await assetsService.getDevice(label.id, signal)
        return { matches: category && category !== data.category ? [] : [data] }
      }
      if (!label?.search) throw new Error("无法识别设备标签")
      const { data } = await assetsService.listDevices(
        { category, search: label.search, page: 1, page_size: 100 },
        signal,
      )
      if (data.total > data.items.length) return { matches: [], incomplete: true }
      return { matches: exactDeviceMatches(data.items, label.search) }
    },
  })

  const matches = lookup.data?.matches ?? []
  const unique =
    raw && lookup.isSuccess && !lookup.isFetching && matches.length === 1 ? matches[0] : null
  useEffect(() => {
    if (unique) onOpen(unique)
  }, [unique, onOpen])
  return (
    <>
      <BarcodeScanButton
        triggerLabel="扫码查设备"
        title="扫码查设备"
        className="h-8"
        description="扫描资产编码、机身 SN 或本站设备二维码。也可选择标签照片。"
        validate={(text) =>
          parseDeviceLabel(text, window.location.origin)
            ? null
            : "请扫描资产编码、机身 SN 或本站设备二维码"
        }
        onScan={setRaw}
      />
      <Dialog
        open={Boolean(raw) && !unique}
        onOpenChange={(open) => {
          if (!open) setRaw("")
        }}
      >
        <DialogContent className="max-h-[85dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {lookup.isFetching ? "正在查找设备" : matches.length ? "选择设备" : "查找设备"}
            </DialogTitle>
            <DialogDescription className="wrap-anywhere">
              {label?.search ?? label?.id}
            </DialogDescription>
          </DialogHeader>
          {lookup.isError ? (
            <div role="alert">
              查找失败，请检查设备是否存在或重试。
              <Button variant="link" onClick={() => void lookup.refetch()}>
                重试
              </Button>
            </div>
          ) : !lookup.isPending && !matches.length ? (
            <p>
              {lookup.data?.incomplete
                ? "匹配范围过大，请扫描完整资产编码。"
                : "当前台账没有精确匹配的设备，请核对设备类别和标签。"}
            </p>
          ) : (
            matches.map((d) => (
              <Button
                key={d.id}
                variant="outline"
                className="h-auto flex-col items-start whitespace-normal py-3 text-left wrap-anywhere"
                onClick={() => {
                  setRaw("")
                  onOpen(d)
                }}
              >
                {d.model_name} · {d.serial_number}
                <span className="font-mono text-xs text-muted-foreground">{d.asset_code}</span>
              </Button>
            ))
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
