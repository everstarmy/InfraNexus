import { useRef, useState } from "react"
import { Flashlight, Focus, ZoomIn } from "lucide-react"
import { Button } from "@/components/ui/button"

type Range = { min: number; max: number; step?: number }
type CameraOptions = {
  torch?: boolean
  zoom?: Range
  focusMode?: string[]
  focusDistance?: Range
}
type Settings = { torch?: boolean; zoom?: number; focusMode?: string; focusDistance?: number }

export function CameraControls({ video }: { video: HTMLVideoElement | null }) {
  const stream = video?.srcObject as MediaStream | null
  const track = stream?.getVideoTracks()[0]
  if (!track?.getCapabilities || !track.applyConstraints) return null
  const caps: CameraOptions = track.getCapabilities() as CameraOptions
  const focus =
    caps.focusMode?.includes("manual") && caps.focusMode.includes("continuous")
      ? caps.focusDistance
      : undefined
  if (!caps.torch && !caps.zoom && !focus) return null
  return (
    <TrackControls key={track.id} track={track} torch={caps.torch} zoom={caps.zoom} focus={focus} />
  )
}

function TrackControls({
  track,
  torch,
  zoom,
  focus,
}: {
  track: MediaStreamTrack
  torch?: boolean
  zoom?: Range
  focus?: Range
}) {
  const [current, setCurrent] = useState<Settings>(() => track.getSettings() as Settings)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [panel, setPanel] = useState<"zoom" | "focusDistance" | null>(null)

  const queued = useRef<Settings | null>(null)
  const applying = useRef(false)

  async function apply(change: Settings) {
    // Slider input may arrive faster than the camera can apply constraints.
    queued.current = { ...queued.current, ...change }
    if (applying.current) return
    applying.current = true
    setBusy(true)
    try {
      while (queued.current) {
        const update: Settings = queued.current
        queued.current = null
        const current = track.getSettings() as Settings
        const next: Settings = {}
        if (torch) next.torch = current.torch ?? false
        if (zoom) next.zoom = current.zoom
        if (focus) {
          next.focusMode = current.focusMode
          if (current.focusMode === "manual") next.focusDistance = current.focusDistance
        }
        Object.assign(next, update)
        if (next.focusMode !== "manual") delete next.focusDistance
        await track.applyConstraints({ advanced: [next as MediaTrackConstraintSet] })
        const settings = track.getSettings() as Settings
        setCurrent(settings)
        setError(
          Object.entries(update).some(([key, value]) => settings[key as keyof Settings] !== value),
        )
      }
    } catch {
      setError(true)
    } finally {
      applying.current = false
      setBusy(false)
    }
  }

  const range = panel === "zoom" ? zoom : focus
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        {torch && (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            aria-pressed={!!current.torch}
            onClick={() => void apply({ torch: !current.torch })}
          >
            <Flashlight />
            {current.torch ? "关闭补光" : "补光灯"}
          </Button>
        )}
        {zoom && zoom.max > zoom.min && (
          <Button
            type="button"
            variant="outline"
            aria-expanded={panel === "zoom"}
            onClick={() => setPanel(panel === "zoom" ? null : "zoom")}
          >
            <ZoomIn />
            {(current.zoom ?? 1).toFixed(1)}×
          </Button>
        )}
        {focus && focus.max > focus.min && (
          <Button
            type="button"
            variant="outline"
            aria-expanded={panel === "focusDistance"}
            onClick={() => setPanel(panel === "focusDistance" ? null : "focusDistance")}
          >
            <Focus />
            手动对焦
          </Button>
        )}
      </div>
      {panel && range && (
        <div className="flex items-center gap-2">
          <input
            key={panel}
            className="h-8 min-w-0 flex-1 accent-primary"
            type="range"
            aria-label={panel === "zoom" ? "缩放倍数" : "对焦距离"}
            min={range.min}
            max={range.max}
            step={range.step || (range.max - range.min) / 100}
            defaultValue={current[panel] ?? range.min}
            onChange={(event) => {
              const value = event.currentTarget.valueAsNumber
              if (panel === "zoom") void apply({ zoom: value })
              else void apply({ focusMode: "manual", focusDistance: value })
            }}
          />
          {panel === "focusDistance" && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void apply({ focusMode: "continuous" })}
            >
              自动对焦
            </Button>
          )}
        </div>
      )}
      {error && (
        <p role="status" className="text-xs text-muted-foreground">
          相机未能应用该设置，请重试。
        </p>
      )}
    </div>
  )
}
