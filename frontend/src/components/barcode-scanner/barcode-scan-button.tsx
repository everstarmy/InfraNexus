import { useEffect, useEffectEvent, useRef, useState } from "react"
import { cn } from "cn"
import {
  AlertCircle,
  Camera,
  CameraOff,
  ImagePlus,
  Loader2,
  RotateCcw,
  ScanLine,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { useBarcodeRecognition } from "./use-barcode-recognition"
import type { BarcodeChoices } from "./barcode-reader"
import { BarcodeChoicePicker } from "./barcode-choice-picker"
import { CameraControls } from "./camera-controls"
import { useCamera } from "./use-camera"

type PhotoStatus = {
  kind: "idle" | "reading" | "error"
  message: string
}

function LabelPhotoInput({
  prominent,
  onChoose,
  onCancel,
  onStartRead,
  onStatus,
  onCode,
  onMultiple,
}: {
  prominent: boolean
  onChoose: () => void
  onCancel: () => void
  onStartRead: () => void
  onStatus: (status: PhotoStatus) => void
  onMultiple: (choices: BarcodeChoices) => void
  onCode: (value: string) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [photoRequest, setPhotoRequest] = useState<{ file: File; seq: number } | null>(null)
  const accept = useEffectEvent(onCode)
  const choose = useEffectEvent(onMultiple)
  const reportStatus = useEffectEvent(onStatus)
  const handleCancel = useEffectEvent(onCancel)

  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    const listener = () => handleCancel()
    input.addEventListener("cancel", listener)
    return () => input.removeEventListener("cancel", listener)
  }, [])

  useEffect(() => {
    if (!photoRequest) return
    const controller = new AbortController()
    let revoked = false
    const url = URL.createObjectURL(photoRequest.file)
    const revoke = () => {
      if (!revoked) {
        revoked = true
        URL.revokeObjectURL(url)
      }
    }
    async function read() {
      try {
        const image = new Image()
        image.src = url
        const [, { createBarcodeReader }] = await Promise.all([
          image.decode(),
          import("./barcode-reader"),
        ])
        if (controller.signal.aborted) return
        const code = await createBarcodeReader(controller.signal)(image)
        if (controller.signal.aborted) return
        if (code) {
          reportStatus({ kind: "idle", message: "" })
          if (typeof code === "string") accept(code)
          else choose(code)
        } else {
          reportStatus({ kind: "error", message: "未识别到标签，请对焦后重新拍摄。" })
        }
      } catch {
        if (!controller.signal.aborted) {
          reportStatus({
            kind: "error",
            message: "照片无法读取，请重新拍摄或选择清晰的标签图片。",
          })
        }
      } finally {
        controller.abort()
        revoke()
      }
    }
    void read()
    return () => {
      controller.abort()
      revoke()
    }
  }, [photoRequest])

  return (
    <label
      className={cn(
        "group/photo relative flex cursor-pointer items-center transition-colors has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50",
        prominent
          ? "gap-3 rounded-xl border border-dashed border-border bg-muted/30 px-3.5 py-3 hover:border-primary/45 hover:bg-primary/5"
          : "justify-between gap-2 rounded-lg border border-border/80 bg-muted/25 px-3 py-2 text-sm hover:border-primary/35 hover:bg-muted/60",
      )}
    >
      {prominent ? (
        <>
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/15 transition-colors group-hover/photo:bg-primary/15">
            <ImagePlus aria-hidden="true" className="size-4.5" />
          </span>
          <span className="min-w-0 flex-1 space-y-0.5">
            <span className="block text-sm font-medium text-foreground">
              拍摄或选择标签照片识别
            </span>
            <span className="block text-xs text-muted-foreground">
              拍照或从相册选取清晰的条码 / 二维码图片
            </span>
          </span>
        </>
      ) : (
        <>
          <span className="flex min-w-0 items-center gap-2">
            <ImagePlus
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground transition-colors group-hover/photo:text-primary"
            />
            <span className="truncate font-medium text-foreground">拍摄或选择标签照片识别</span>
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">拍照 / 相册</span>
        </>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="sr-only"
        onClick={() => {
          setPhotoRequest(null)
          onChoose()
        }}
        onChange={(e) => {
          const next = e.target.files?.[0]
          if (next) {
            onStartRead()
            setPhotoRequest((prev) => ({ file: next, seq: (prev?.seq ?? 0) + 1 }))
          } else {
            onCancel()
          }
          e.target.value = ""
        }}
      />
    </label>
  )
}

export interface BarcodeScanButtonProps {
  /** Delivers the decoded text verbatim after validation. */
  onScan: (text: string) => void
  /** Pure check used both to annotate candidates and to validate a single result. */
  validate?: (text: string) => string | null
  triggerLabel?: string
  title?: string
  description?: string
  disabled?: boolean
  className?: string
}

export function BarcodeScannerPanel({
  onScan,
  validate,
  footer,
}: Pick<BarcodeScanButtonProps, "onScan" | "validate"> & { footer?: React.ReactNode }) {
  const [video, setVideo] = useState<HTMLVideoElement | null>(null)
  const [validationError, setValidationError] = useState<string | null>(null)
  // The system camera may background the browser while taking a label photo.
  const [takingPhoto, setTakingPhoto] = useState(false)
  const [photoStatus, setPhotoStatus] = useState<PhotoStatus>({ kind: "idle", message: "" })
  const [choices, setChoices] = useState<BarcodeChoices | null>(null)
  const [photoSession, setPhotoSession] = useState(0)
  const { status, retry } = useCamera(takingPhoto || choices ? null : video)

  function showChoices(next: BarcodeChoices) {
    setValidationError(null)
    setChoices(next)
  }

  function resumeLive() {
    setPhotoSession(n => n + 1)
    setTakingPhoto(false)
    setChoices(null)
    setPhotoStatus({ kind: "idle", message: "" })
    setValidationError(null)
  }

  function acceptCode(code: string) {
    const message = validate?.(code)
    if (message) {
      setValidationError(message)
      return false
    }
    setValidationError(null)
    onScan(code)
    return true
  }

  const isCameraError = status.phase === "error"
  const isLiveReady = !choices && !takingPhoto && status.phase === "ready"
  const recognition = useBarcodeRecognition(isLiveReady ? video : null, acceptCode, showChoices, () =>
    setValidationError(null),
  )

  const hasBannerStatus = Boolean(photoStatus.message || validationError)

  function handleRestartCamera() {
    resumeLive()
    retry()
  }

  return (
    <>
      <div className="space-y-3 px-5 pb-4">
        {choices && (
          <BarcodeChoicePicker
            choices={choices}
            validate={validate}
            onChoose={acceptCode}
            onResume={() => {
              recognition.rescan()
              resumeLive()
            }}
          />
        )}
        <div hidden={!!choices} className="relative aspect-[4/3] max-h-[min(42svh,20rem)] w-full overflow-hidden rounded-xl bg-zinc-950 ring-1 ring-inset ring-foreground/10">
          <video
            ref={setVideo}
            aria-label="扫码预览"
            autoPlay
            playsInline
            muted
            className={cn(
              "block size-full object-contain transition-opacity duration-200",
              isLiveReady ? "opacity-100" : "opacity-0",
            )}
          />

          {isLiveReady && (
            <>
              <div aria-hidden="true" className="pointer-events-none absolute inset-0">
                <div
                  className={cn(
                    "absolute inset-1.5 rounded-xl border shadow-[0_0_0_9999px_rgba(9,9,11,0.52)] transition-colors",
                    validationError ? "border-warning/50" : "border-white/15",
                  )}
                >
                  <span
                    className={cn(
                      "absolute -top-px -left-px size-5 rounded-tl-xl border-t-2 border-l-2 transition-colors",
                      validationError
                        ? "border-warning"
                        : recognition.failed
                          ? "border-destructive"
                          : "border-primary",
                    )}
                  />
                  <span
                    className={cn(
                      "absolute -top-px -right-px size-5 rounded-tr-xl border-t-2 border-r-2 transition-colors",
                      validationError
                        ? "border-warning"
                        : recognition.failed
                          ? "border-destructive"
                          : "border-primary",
                    )}
                  />
                  <span
                    className={cn(
                      "absolute -bottom-px -left-px size-5 rounded-bl-xl border-b-2 border-l-2 transition-colors",
                      validationError
                        ? "border-warning"
                        : recognition.failed
                          ? "border-destructive"
                          : "border-primary",
                    )}
                  />
                  <span
                    className={cn(
                      "absolute -right-px -bottom-px size-5 rounded-br-xl border-r-2 border-b-2 transition-colors",
                      validationError
                        ? "border-warning"
                        : recognition.failed
                          ? "border-destructive"
                          : "border-primary",
                    )}
                  />
                  {!validationError && !recognition.failed && (
                    <div className="animate-barcode-scan absolute inset-x-3 h-0.5 -translate-y-1/2 rounded-full bg-gradient-to-r from-transparent via-primary to-transparent shadow-[0_0_12px_var(--color-primary)]" />
                  )}
                </div>
              </div>

              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-full bg-black/55 px-2.5 py-1 text-xs font-medium text-white/95 ring-1 ring-white/15 backdrop-blur-md"
              >
                <span className="relative flex size-2">
                  <span className="animate-soft-ping absolute inline-flex size-full rounded-full bg-emerald-400" />
                  <span className="relative inline-flex size-2 rounded-full bg-emerald-400" />
                </span>
                实时识别中
              </div>

              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center px-3"
              >
                <span className="rounded-full bg-black/55 px-2.5 py-1 text-xs text-white/90 ring-1 ring-white/10 backdrop-blur-md">
                  单码自动识别，多码可点选
                </span>
              </div>
            </>
          )}

          {!isCameraError && !isLiveReady && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-5 text-center text-white/90">
              {takingPhoto ? (
                <>
                  <div className="flex size-11 items-center justify-center rounded-full bg-white/10 text-white ring-1 ring-white/15">
                    <Camera aria-hidden="true" className="size-5" />
                  </div>
                  <p className="text-sm text-white/85">{hasBannerStatus ? "实时扫码已暂停" : "已暂停实时预览，等待选择标签照片"}</p>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={resumeLive}
                  >
                    返回实时扫码
                  </Button>
                </>
              ) : status.phase === "starting" ? (
                <>
                  <div className="flex size-11 items-center justify-center rounded-full bg-primary/15 text-primary ring-1 ring-primary/25">
                    <Loader2 aria-hidden="true" className="size-5 animate-spin" />
                  </div>
                  <p role={hasBannerStatus ? undefined : "status"} className="text-sm text-white/85">
                    正在打开摄像头…
                  </p>
                </>
              ) : (
                <>
                  <div className="flex size-11 items-center justify-center rounded-full bg-white/10 text-white/85 ring-1 ring-white/15">
                    <Camera aria-hidden="true" className="size-5" />
                  </div>
                  <p role={hasBannerStatus ? undefined : "status"} className="text-sm text-white/85">
                    相机已暂停，返回页面后继续扫码。
                  </p>
                </>
              )}
            </div>
          )}

          {isCameraError && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-muted/95 p-5 text-center dark:bg-zinc-900/95">
              <div className="flex size-11 items-center justify-center rounded-full bg-destructive/12 text-destructive ring-1 ring-destructive/20">
                <CameraOff aria-hidden="true" className="size-5" />
              </div>
              <div role="alert" className="max-w-xs space-y-1">
                <p className="text-sm font-medium text-foreground">摄像头暂不可用</p>
                <p className="text-xs leading-relaxed text-muted-foreground">{status.message}</p>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={handleRestartCamera}>
                <RotateCcw aria-hidden="true" />
                重启摄像头
              </Button>
            </div>
          )}
        </div>

        {isLiveReady && <CameraControls video={video} />}
        {!isCameraError && recognition.failed && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-lg border border-destructive/25 bg-destructive/8 px-3 py-2.5 text-sm text-destructive"
          >
            <div className="flex min-w-0 items-center gap-2">
              <AlertCircle aria-hidden="true" className="size-4 shrink-0" />
              <span>暂时无法识别画面。</span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                setValidationError(null)
                recognition.retry()
              }}
            >
              重试识别
            </Button>
          </div>
        )}

        {hasBannerStatus && (
          <div
            role="status"
            className={cn(
              "flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm",
              photoStatus.message
                ? photoStatus.kind === "reading"
                  ? "border-border bg-muted/50 text-foreground"
                  : "border-warning/35 bg-warning/10 text-foreground"
                : "border-warning/35 bg-warning/10 text-foreground",
            )}
          >
            {photoStatus.message && photoStatus.kind === "reading" ? (
              <Loader2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 animate-spin text-primary" />
            ) : (
              <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
            )}
            <span className="min-w-0 leading-snug">
              {photoStatus.message || validationError}
            </span>
          </div>
        )}

        <LabelPhotoInput
          key={photoSession}
          prominent={!choices && (isCameraError || takingPhoto)}
          onChoose={() => {
            setTakingPhoto(true)
            setValidationError(null)
            setPhotoStatus({ kind: "idle", message: "" })
          }}
          onCancel={() => {
            setTakingPhoto(false)
          }}
          onStartRead={() => {
            setTakingPhoto(true)
            setChoices(null)
            setValidationError(null)
            setPhotoStatus({ kind: "reading", message: "正在识别标签照片…" })
          }}
          onStatus={setPhotoStatus}
          onMultiple={showChoices}
          onCode={acceptCode}
        />
      </div>

      <DialogFooter className="mx-0 mb-0 px-5 py-3">
        {footer ?? <DialogClose render={<Button type="button" variant="outline" />}>返回输入</DialogClose>}
      </DialogFooter>
    </>
  )
}

export function BarcodeScanButton({
  disabled,
  onScan,
  validate,
  triggerLabel = "相机扫码",
  title = "扫描二维码或条码",
  description = "将二维码或条码对准画面中央。",
  className,
}: BarcodeScanButtonProps) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  return (
    <Dialog open={open && !disabled} onOpenChange={setOpen}>
      <DialogTrigger
        disabled={disabled}
        render={<Button type="button" variant="outline" className={cn("gap-1.5", className)} />}
      >
        <ScanLine
          aria-hidden="true"
          className="size-4 text-primary/80 transition-colors group-hover/button:text-primary"
        />
        {triggerLabel}
      </DialogTrigger>
      <DialogContent
        className="max-h-[92svh] gap-0 overflow-y-auto p-0 sm:max-w-md"
        showCloseButton
      >
        <div className="flex items-start gap-3 px-5 pt-5 pr-12 pb-3.5">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/15">
            <ScanLine className="size-4.5" aria-hidden="true" />
          </div>
          <DialogHeader className="gap-1">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
        </div>
        {open && !disabled && (
          <BarcodeScannerPanel
            validate={validate}
            onScan={(value) => {
              setOpen(false)
              onScan(value)
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
