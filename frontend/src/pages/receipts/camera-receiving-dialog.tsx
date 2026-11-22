import { useCallback, useEffect, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Camera } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import type { ArrivalOrderState } from "@/services/arrival-orders"
import { createIdempotencyKey, type AssetLocationInput } from "@/services/receiving-metadata"
import {
  findQuickItem,
  queuedPhotoTargets,
  QUICK_RECEIVING_REFRESH_MS,
  type DeviceScan,
  type QueueEntry,
} from "@/services/quick-receiving"
import { captureReceivingPhoto, useReceivingCamera } from "./receiving-camera"
import type { createSerialBarcodeReader } from "./serial-barcode-reader"

type CameraSessionProps = {
  order: string
  orderState: ArrivalOrderState
  operatorNames: ReadonlyMap<string, string>
  line: string
  lineName: string
  location: AssetLocationInput
  db: IDBDatabase
  pending: number
  syncIssue: string | undefined
  enqueue: (entries: QueueEntry[]) => Promise<void>
  onClose: () => void
}

export function CameraReceivingDialog({
  order,
  orderState,
  operatorNames,
  line,
  lineName,
  location,
  db,
  pending,
  syncIssue,
  enqueue,
  onClose,
}: CameraSessionProps) {
  const [video, setVideo] = useState<HTMLVideoElement | null>(null)
  const { status: camera, retry } = useReceivingCamera(video)
  const [target, setTarget] = useState<DeviceScan | null>(null)
  const serial = target?.data.serial_number ?? ""
  const [manual, setManual] = useState(false)
  const [typed, setTyped] = useState("")
  const [error, setError] = useState("")
  const [readError, setReadError] = useState(false)
  const [readAttempt, setReadAttempt] = useState(0)
  const reader = useRef<ReturnType<typeof createSerialBarcodeReader> | null>(null)
  const ignoreLabel = useRef("")
  const [saving, setSaving] = useState(false)
  const savingLock = useRef(false)
  const alive = useRef(false)
  const [unsavedPhoto, setUnsavedPhoto] = useState<File | null>(null)
  const [lastSaved, setLastSaved] = useState({ serial: "", count: 0 })
  const photographed = useRef(new Set<string>())
  const [queued, setQueued] = useState<Awaited<ReturnType<typeof queuedPhotoTargets>> | null>(null)
  useEffect(() => {
    alive.current = true
    let closed = false
    queuedPhotoTargets(db, line)
      .then((result) => {
        if (!closed) setQueued(result)
      })
      .catch(() => {
        if (!closed) setError("无法核对本机待同步的照片，请留意重复扫码。")
      })
    return () => {
      alive.current = false
      closed = true
    }
  }, [db, line])
  const lookup = useQuery({
    queryKey: ["quick-camera-item", order, line, serial.toUpperCase()],
    queryFn: ({ signal }) => findQuickItem(order, line, serial, signal),
    enabled: !!target,
    retry: false,
    staleTime: 0,
    gcTime: 60000,
    refetchInterval: QUICK_RECEIVING_REFRESH_MS,
  })

  const lockSerial = useCallback(
    (raw: string) => {
      const number = raw.trim()
      if (!/^[!-~]{1,128}$/.test(number)) {
        setError("此标签不是有效 SN，请对准序列号标签或手输 SN。")
        return false
      }
      ignoreLabel.current = number.toUpperCase()
      setTarget({
        key: createIdempotencyKey("scan"),
        data: { serial_number: number, line_id: line, location: { ...location } },
      })
      setError("")
      setManual(false)
      setTyped("")
      return true
    },
    [line, location],
  )

  useEffect(() => {
    if (!video || camera.phase !== "ready" || target || manual) return
    let closed = false
    let timer: ReturnType<typeof setTimeout>
    let previous = ""
    let emptyFrames = 0
    const preview = video
    async function start() {
      try {
        if (!reader.current) {
          const { createSerialBarcodeReader } = await import("./serial-barcode-reader")
          if (closed) return
          reader.current = createSerialBarcodeReader()
        }
        const decode = reader.current
        function tick() {
          if (closed) return
          try {
            const code = decode(preview)?.trim() ?? ""
            if (!code) {
              previous = ""
              // A label held in view must not become a second device after the shutter.
              if (++emptyFrames >= 3) ignoreLabel.current = ""
            } else {
              emptyFrames = 0
              if (
                code.toUpperCase() !== ignoreLabel.current &&
                code === previous &&
                lockSerial(code)
              )
                return
              previous = code
            }
            timer = setTimeout(tick, 180)
          } catch {
            setReadError(true)
          }
        }
        tick()
      } catch {
        if (!closed) setReadError(true)
      }
    }
    void start()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [video, camera.phase, target, manual, lockSerial, readAttempt])

  const item = lookup.data
  const canShoot = orderState === "open" || (orderState === "completed" && !!item)
  const hasLocalPhoto =
    photographed.current.has(serial.toUpperCase()) ||
    queued?.serials.has(serial.toUpperCase()) ||
    (item && queued?.itemIds.has(item.id))
  const hasPhoto = hasLocalPhoto || (item?.photo_count ?? 0) > 0
  const full = (item?.photo_count ?? 0) >= 20
  const blocked = !!item?.receipt_id || full || !canShoot
  function nextDevice() {
    setUnsavedPhoto(null)
    setTarget(null)
    setError("")
  }
  async function shoot() {
    if (
      !target ||
      !video ||
      (blocked && !unsavedPhoto) ||
      savingLock.current ||
      (!unsavedPhoto && camera.phase !== "ready")
    )
      return
    savingLock.current = true
    setSaving(true)
    setError("")
    let file = unsavedPhoto
    try {
      file ??= await captureReceivingPhoto(video, serial)
      if (!alive.current) return
      // A known item can receive evidence directly, retaining its original registrar and location.
      // For a new SN, one durable entry registers the device before uploading the evidence.
      const device = item
        ? { id: item.id, serial: item.serial_number, line_id: item.line_id }
        : target
      await enqueue([{ key: target.key + "-photo", command: { kind: "photo", device, file } }])
      if (!alive.current) return
      photographed.current.add(serial.toUpperCase())
      setLastSaved((prev) => ({ serial, count: prev.count + 1 }))
      nextDevice()
    } catch (cause) {
      if (alive.current) {
        setUnsavedPhoto(file)
        setError(
          file
            ? "照片尚未保存。请检查本机剩余空间，再重试保存。"
            : cause instanceof Error
              ? cause.message
              : "拍摄失败，请重试。",
        )
      }
    } finally {
      savingLock.current = false
      if (alive.current) setSaving(false)
    }
  }

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !savingLock.current && !unsavedPhoto) onClose()
      }}
    >
      <DialogContent showCloseButton={false} className="max-h-[94svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>手机连续收货</DialogTitle>
          <DialogDescription className="break-all">
            {lineName} · 本轮已保存 {lastSaved.count} 张 · 本机待同步 {pending} 条
          </DialogDescription>
        </DialogHeader>
        <div className="relative overflow-hidden rounded-lg bg-black">
          <video
            ref={setVideo}
            autoPlay
            playsInline
            muted
            aria-label="摄像头预览"
            className="block h-[min(38svh,22rem)] w-full object-contain"
          />
          {camera.phase === "ready" && !target && !manual && !readError && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-1/2 h-1/4 w-2/3 max-w-64 -translate-x-1/2 -translate-y-1/2 rounded-md border border-white/80 ring-1 ring-black/50"
            />
          )}
        </div>
        {camera.phase === "starting" && <p role="status">正在打开摄像头…</p>}
        {camera.phase === "paused" && <p role="status">摄像头已暂停</p>}
        {orderState !== "open" && (
          <p role="status" className="text-sm text-muted-foreground">
            订单已停止接收新登记。
          </p>
        )}
        {camera.phase === "error" && (
          <div role="alert" className="grid gap-2">
            <p>{camera.message}</p>
            <Button variant="outline" onClick={retry}>
              重启摄像头
            </Button>
          </div>
        )}
        {target ? (
          <div className="grid min-w-0 gap-2">
            <p className="text-sm text-muted-foreground">当前设备 SN</p>
            <strong className="break-all font-mono" aria-live="polite">
              {serial}
            </strong>
            <div role="status" className="grid gap-1 text-sm">
              {item?.review_item_id ? (
                <p>该设备已转普通验收，请在对应验收单中处理。</p>
              ) : item?.receipt_id ? (
                <p>该设备已入库。</p>
              ) : full ? (
                <p>该设备已有 20 张照片，已达上限。</p>
              ) : item ? (
                <p>已登记，服务端已有 {item.photo_count} 张验收照片。</p>
              ) : lookup.isError || lookup.fetchStatus === "paused" ? (
                <p>已有照片数量待联网核对。</p>
              ) : lookup.isPending ? (
                <p>正在核对已有照片…</p>
              ) : (
                <p>当前订单明细中尚无该 SN 的登记。</p>
              )}
              {item && <p>登记人 {operatorNames.get(item.operator_id) ?? "—"}</p>}
              {hasLocalPhoto && <p>本机已为此 SN 留存过照片。</p>}
            </div>
            {(blocked || hasPhoto) && !unsavedPhoto && (
              <Button className="min-h-11" disabled={saving} onClick={nextDevice}>
                跳过，扫下一台
              </Button>
            )}
            {(!blocked || unsavedPhoto) && (
              <Button
                className="min-h-11"
                variant={hasPhoto && !unsavedPhoto ? "outline" : "default"}
                onClick={shoot}
                disabled={saving || (camera.phase !== "ready" && !unsavedPhoto)}
              >
                <Camera aria-hidden="true" />
                {saving
                  ? "正在保存…"
                  : unsavedPhoto
                    ? "重试保存并继续"
                    : hasPhoto
                      ? "追加照片并扫下一台"
                      : "拍照并扫下一台"}
              </Button>
            )}
            {((!hasPhoto && !blocked) || unsavedPhoto) && (
              <Button variant="outline" className="min-h-11" disabled={saving} onClick={nextDevice}>
                {unsavedPhoto ? "放弃本张并重新扫码" : "重新扫码"}
              </Button>
            )}
          </div>
        ) : (
          camera.phase === "ready" && (
            <div className="grid gap-2">
              {lastSaved.serial && (
                <p role="status" className="break-all">
                  已保存 {lastSaved.serial} 的验收照片。
                </p>
              )}
              {manual ? (
                <form
                  className="grid gap-2"
                  onSubmit={(e) => {
                    e.preventDefault()
                    lockSerial(typed)
                  }}
                >
                  <label>
                    设备 SN
                    <Input
                      autoFocus
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={typed}
                      onChange={(e) => setTyped(e.target.value)}
                    />
                  </label>
                  <Button className="min-h-11" type="submit" disabled={!typed.trim()}>
                    锁定 SN
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setManual(false)
                      setError("")
                    }}
                  >
                    返回扫码
                  </Button>
                </form>
              ) : (
                <>
                  <p role="status">请将一台设备的 SN 条码对准画面中央。</p>
                  {readError && (
                    <div role="alert">
                      识别组件未就绪。
                      <Button
                        variant="outline"
                        onClick={() => {
                          setReadError(false)
                          setReadAttempt((n) => n + 1)
                        }}
                      >
                        重试识别
                      </Button>
                    </div>
                  )}
                  <Button variant="outline" className="min-h-11" onClick={() => setManual(true)}>
                    手输 SN
                  </Button>
                </>
              )}
            </div>
          )
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {syncIssue && (
          <p role="status" className="break-all text-sm text-destructive">
            同步待处理 · {syncIssue}
          </p>
        )}
        <Button className="min-h-11" variant="ghost" disabled={saving} onClick={onClose}>
          {unsavedPhoto ? "放弃本张并结束" : "结束连收"}
        </Button>
      </DialogContent>
    </Dialog>
  )
}
