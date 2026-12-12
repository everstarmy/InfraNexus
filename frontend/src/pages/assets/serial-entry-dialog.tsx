import { ScanLine, CheckCircle2 } from "lucide-react"
import { ContinuousSerialScanner } from "@/components/receiving/continuous-serial-scanner"
import { useScanFeedback } from "@/components/barcode-scanner/use-scan-feedback"
import { SerialScanInput } from "@/components/receiving/serial-scan-input"
import { useEffect, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { getErrorMessage, isVersionConflict } from "@/lib/api-error"
import { fetchAllPages } from "@/lib/fetch-all-pages"
import { queryKeys } from "@/lib/query-keys"
import { assetsService, type AssetComponentListParams } from "@/services/assets"
import { createIdempotencyKey } from "@/services/receiving-metadata"

export function SerialEntryDialog({
  filters,
  deviceId,
  deviceName,
  onClose,
}: {
  filters: AssetComponentListParams
  deviceId: string
  deviceName: string
  onClose: () => void
}) {
  const client = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const inFlight = useRef(false)
  const previousWrite = useRef<{ id: string; version: number; serial: string; key: string } | null>(
    null,
  )
  const [step, setStep] = useState(0)
  const [draft, setDraft] = useState({ id: "", serial: "" })
  const [continuous, setContinuous] = useState(false)
  const [history, setHistory] = useState<{ code: string; manufacturer: string; serial: string }[]>(
    [],
  )
  const feedback = useScanFeedback()
  const params = { ...filters, serial_status: "missing", page: 1, page_size: 1 } as const

  // Keep the displayed label tied to the same part until the operator saves or reloads it.
  const queue = useQuery({
    queryKey: ["component-serial-entry", params, step],
    queryFn: ({ signal }) => assetsService.listComponents(params, signal),
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const baseline = useQuery({
    queryKey: [...queryKeys.assetDeviceOriginalItems(deviceId), "all-model-names"],
    queryFn: async ({ signal }) => {
      const items = await fetchAllPages((page) =>
        assetsService.listOriginalConfigurationItems(deviceId, { page, page_size: 100 }, signal),
      )
      return Object.fromEntries(items.map((item) => [item.part_item_id, item.snapshot.name]))
    },
    staleTime: "static",
  })
  const part = queue.data?.data.items[0]
  const serial = part?.id === draft.id ? draft.serial : ""
  const modelName = part && baseline.data?.[part.id]
  type Part = NonNullable<typeof part>
  const save = useMutation({
    mutationFn: async ({ part, value }: { part: Part; value: string }) => {
      const previous = previousWrite.current
      const key =
        previous?.id === part.id && previous.version === part.version && previous.serial === value
          ? previous.key
          : createIdempotencyKey("part-sn")
      previousWrite.current = { id: part.id, version: part.version, serial: value, key }
      return assetsService.fillComponentSerialNumber(
        part.id,
        part.version,
        value,
        "现场核对组件标签后连续补录",
        key,
      )
    },
    onSuccess: async (_, { part, value }) => {
      if (continuous) feedback.success()
      setHistory((items) => [
        { code: part.internal_code, manufacturer: part.manufacturer_id, serial: value },
        ...items,
      ])
      setDraft({ id: "", serial: "" })
      previousWrite.current = null
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.assetComponentsAll }),
        client.invalidateQueries({ queryKey: queryKeys.assetDevicesAll }),
      ])
      setStep((n) => n + 1)
    },
    onSettled: () => {
      inFlight.current = false
    },
  })

  useEffect(() => {
    if (!continuous && part && !save.isPending) input.current?.focus()
  }, [part, save.isPending, continuous])

  const conflict = isVersionConflict(save.error)
  const complete = !!queue.data && !part && !queue.isError

  function updateDraft(value: string) {
    if (!part || inFlight.current) return
    if (!conflict) save.reset()
    setDraft({ id: part.id, serial: value })
  }

  function submit() {
    if (!part || !serial.trim() || inFlight.current || conflict || queue.isError) return
    inFlight.current = true
    save.mutate({ part, value: serial.trim() })
  }

  const error = save.isError && (
    <div role="alert" className="space-y-2 text-sm text-destructive">
      <p>{getErrorMessage(save.error, "保存失败，请核对后重试")}</p>
      {conflict && (
        <Button
          variant="outline"
          type="button"
          onClick={() => {
            save.reset()
            setStep((n) => n + 1)
          }}
        >
          重新核对待补组件
        </Button>
      )}
    </div>
  )

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !inFlight.current) onClose()
      }}
    >
      <DialogContent
        className="max-h-[94svh] gap-3 overflow-y-auto sm:max-w-md"
        showCloseButton={!save.isPending}
      >
        <DialogHeader>
          <DialogTitle>连续补录组件序列号</DialogTitle>
          <DialogDescription className="wrap-anywhere">{deviceName}</DialogDescription>
        </DialogHeader>
        {history.length > 0 && (
          <details className="min-w-0 rounded-lg bg-muted/50 px-3 py-2 text-xs">
            <summary className="cursor-pointer">
              <span role="status" className="wrap-anywhere">
                <CheckCircle2 className="mr-1 inline size-4 text-primary" />
                已保存 {history.length} 件 · 最近 {history[0].serial}
              </span>
            </summary>
            <ol className="mt-2 max-h-32 space-y-2 overflow-y-auto">
              {history.map((item) => (
                <li key={item.code} className="wrap-anywhere">
                  <div className="font-mono">{item.serial}</div>
                  <div className="text-muted-foreground">{item.code}</div>
                </li>
              ))}
            </ol>
          </details>
        )}
        {continuous && !complete && (
          <div className="grid min-w-0 gap-2">
            {part && (
              <div className="text-sm">
                <div className="flex items-start justify-between gap-2 font-semibold">
                  <span className="wrap-anywhere">{modelName || part.part_model_revision_id}</span>
                  <span className="shrink-0">剩余 {queue.data?.data.total} 件</span>
                </div>
                <p className="text-xs text-muted-foreground wrap-anywhere">
                  {part.slot_key || (part.placement.kind === "installed" ? "槽位未登记" : "未装机")}{" "}
                  · {part.internal_code}
                </p>
              </div>
            )}
            <ContinuousSerialScanner
              target={part && part.id + "/" + part.version}
              serial={serial}
              saving={save.isPending}
              blocked={conflict || queue.isError}
              alreadySaved={(value) =>
                history.some(
                  (item) =>
                    item.manufacturer === part?.manufacturer_id &&
                    item.serial.toUpperCase() === value.toUpperCase(),
                )
              }
              onChange={updateDraft}
              onSubmit={submit}
              onManual={() => {
                feedback.stop()
                setContinuous(false)
              }}
            />
            {error}
            <Button variant="outline" disabled={save.isPending} onClick={onClose}>
              结束补录
            </Button>
          </div>
        )}
        {queue.isError ? (
          <div role="alert" className="space-y-2">
            <p>{getErrorMessage(queue.error, "读取待补组件失败")}</p>
            <Button variant="outline" onClick={() => void queue.refetch()}>
              重试加载
            </Button>
          </div>
        ) : !queue.data ? (
          <p role="status">正在读取待补组件…</p>
        ) : !part ? (
          <div className="space-y-3">
            <p role="status">当前筛选范围内的组件已全部补录。</p>
            <Button onClick={onClose}>返回组件列表</Button>
          </div>
        ) : continuous ? null : (
          <form
            className="min-w-0 space-y-4"
            onSubmit={(e) => {
              e.preventDefault()
              submit()
            }}
          >
            <p className="text-sm font-semibold">剩余 {queue.data.data.total} 件</p>
            <dl className="grid grid-cols-12 gap-3 rounded-md border p-3 text-sm">
              {[
                [
                  "型号",
                  modelName || (baseline.isLoading ? "读取中…" : part.part_model_revision_id),
                ],
                [
                  "槽位",
                  part.slot_key || (part.placement.kind === "installed" ? "未登记" : "未装机"),
                ],
                ["组件编码", part.internal_code],
              ].map(([label, value]) => (
                <div key={label} className={label === "组件编码" ? "col-span-12" : "col-span-6"}>
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="mt-1 wrap-anywhere">{value}</dd>
                </div>
              ))}
            </dl>
            <div className="space-y-2">
              <Label htmlFor="continuous-part-sn">组件标签序列号</Label>
              <SerialScanInput
                key={part.id}
                id="continuous-part-sn"
                ref={input}
                value={serial}
                autoComplete="off"
                placeholder="扫描或输入组件 SN"
                disabled={save.isPending}
                onValueChange={updateDraft}
              />
            </div>
            {error}
            <Button
              type="button"
              className="min-h-11 w-full"
              variant="outline"
              disabled={save.isPending || conflict}
              onClick={() => {
                feedback.start()
                setContinuous(true)
              }}
            >
              <ScanLine />
              连续扫码
            </Button>
            <div className="flex justify-end gap-2">
              <Button variant="outline" type="button" disabled={save.isPending} onClick={onClose}>
                结束补录
              </Button>
              <Button
                type="submit"
                disabled={!serial.trim() || save.isPending || isVersionConflict(save.error)}
              >
                {save.isPending ? "正在保存…" : "保存并继续"}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
