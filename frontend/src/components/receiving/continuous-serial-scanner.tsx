import { useEffect, useEffectEvent, useRef, useState } from "react"
import { Keyboard, ScanLine, Undo2 } from "lucide-react"
import {
  BarcodeChoicePicker,
  type BarcodeChoices,
  CameraControls,
  useBarcodeRecognition,
  useCamera,
} from "@/components/barcode-scanner"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { serialFromLabel, validateSerialLabel } from "./serial-label"

interface ContinuousSerialScannerProps {
  target: string | undefined
  serial: string
  saving: boolean
  blocked: boolean
  alreadySaved: (value: string) => boolean
  onChange: (value: string) => void
  onSubmit: () => void
  onManual: () => void
}

export function ContinuousSerialScanner({
  target,
  serial,
  saving,
  blocked,
  alreadySaved,
  onChange,
  onSubmit,
  onManual,
}: ContinuousSerialScannerProps) {
  const [video, setVideo] = useState<HTMLVideoElement | null>(null)
  const { status, retry } = useCamera(video)
  const [choices, setChoices] = useState<BarcodeChoices | null>(null)
  const [message, setMessage] = useState("")
  const [auto, setAuto] = useState(false)
  const [countdown, setCountdown] = useState(0)
  const pending = useRef<{ target: string; value: string } | null>(null)
  const dismissed = useRef("")
  const ready = status.phase === "ready"
  const scanning = ready && !!target && !serial && !choices && !saving && !blocked

  function cancelTimer() {
    pending.current = null
    setCountdown(0)
  }

  function validate(raw: string) {
    const reason = validateSerialLabel(raw)
    if (reason) return reason
    const value = serialFromLabel(raw)
    if (alreadySaved(value)) return "本轮已保存，请换下一张标签。"
    if (value.toUpperCase() === dismissed.current) return "已撤销，请先移开标签。"
    return null
  }

  function accept(raw: string) {
    if (!target || saving || blocked || serial) return false
    const reason = validate(raw)
    if (reason) {
      setMessage(reason)
      return false
    }
    const value = serialFromLabel(raw)
    dismissed.current = ""
    setMessage("")
    setChoices(null)
    onChange(value)
    if (auto) {
      pending.current = { target, value }
      setCountdown(3)
    }
    return true
  }

  let hint = auto ? "识别后 3 秒自动保存" : "请对准组件 SN 标签"
  if (!scanning) hint = "等待下一件"
  if (serial) hint = "请核对序列号"
  if (countdown) hint = `${countdown} 秒后自动保存`
  if (saving) hint = "正在保存…"

  const recognition = useBarcodeRecognition(
    scanning ? video : null,
    accept,
    (group) => {
      // An unchanged label beside a product URL must not reopen the picker after each save.
      const reasons = group.candidates.map((item) => validate(item.text))
      if (reasons.every(Boolean)) {
        const duplicate = group.candidates.findIndex((item) => !validateSerialLabel(item.text))
        if (duplicate >= 0) {
          setMessage(reasons[duplicate]!)
          return false
        }
      }
      setMessage("")
      setChoices(group)
    },
    () => {
      dismissed.current = ""
      setMessage("")
    },
  )

  function submit() {
    cancelTimer()
    onSubmit()
  }

  const tick = useEffectEvent(() => {
    const scheduled = pending.current
    if (
      !scheduled ||
      scheduled.target !== target ||
      scheduled.value !== serial ||
      !auto ||
      blocked ||
      saving ||
      !ready ||
      document.hidden
    ) {
      cancelTimer()
      return
    }
    if (countdown === 1) submit()
    else setCountdown(countdown - 1)
  })

  useEffect(() => {
    if (!countdown) return
    const timer = setTimeout(tick, 1000)
    document.addEventListener("visibilitychange", cancelTimer)
    window.addEventListener("pagehide", cancelTimer)
    return () => {
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", cancelTimer)
      window.removeEventListener("pagehide", cancelTimer)
    }
  }, [countdown])

  function undo() {
    cancelTimer()
    dismissed.current = serial.trim().toUpperCase()
    onChange("")
    setMessage("已撤销，请移开标签后再扫。")
  }

  return (
    <div className="grid min-w-0 gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-sm">
          <Switch
            checked={auto}
            disabled={saving}
            onCheckedChange={(checked) => {
              cancelTimer()
              setAuto(checked)
            }}
          />
          自动保存
        </label>
        <Button type="button" variant="outline" disabled={saving} onClick={onManual}>
          <Keyboard />
          返回手输
        </Button>
      </div>
      {choices && (
        <BarcodeChoicePicker
          choices={choices}
          validate={validate}
          onChoose={accept}
          onResume={() => {
            recognition.rescan()
            setChoices(null)
          }}
        />
      )}
      <div hidden={!!choices} className="relative overflow-hidden rounded-xl bg-black">
        <video
          ref={setVideo}
          autoPlay
          playsInline
          muted
          aria-label="连续扫码预览"
          className="block h-[min(32svh,18rem)] w-full object-contain"
        />
        {ready && (
          <div className="absolute inset-x-0 bottom-2 flex justify-center px-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-black/75 px-3 py-1 text-xs text-white">
              <ScanLine className="size-4" />
              {hint}
            </span>
          </div>
        )}
        {!ready && (
          <div className="absolute inset-0 grid place-content-center gap-3 p-4 text-center text-sm text-white">
            {status.phase === "error" ? (
              <>
                <p role="alert">{status.message}</p>
                <Button type="button" variant="secondary" onClick={retry}>
                  重启摄像头
                </Button>
              </>
            ) : status.phase === "paused" ? (
              "相机已暂停"
            ) : (
              "正在打开摄像头…"
            )}
          </div>
        )}
      </div>
      {scanning && <CameraControls video={video} />}
      {recognition.failed && (
        <Button variant="outline" type="button" onClick={recognition.retry}>
          重试识别
        </Button>
      )}
      {message && !serial && (
        <p className="text-sm text-warning" role="status">
          {message}
        </p>
      )}
      {serial && (
        <div className="grid gap-2">
          <p role="status" className="rounded-lg bg-muted px-3 py-2 font-mono text-sm break-all">
            {serial}
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={saving || blocked}
              onClick={undo}
            >
              <Undo2 />
              撤销本次
            </Button>
            <Button
              type="button"
              className="min-h-11 flex-1"
              disabled={saving || blocked || !serial.trim()}
              onClick={submit}
            >
              {saving ? "正在保存…" : countdown ? "立即保存" : "保存并继续"}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
