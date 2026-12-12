import { useState } from "react"
import { RotateCcw } from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import type { BarcodeChoices } from "./barcode-reader"

interface BarcodeChoicePickerProps {
  choices: BarcodeChoices
  validate?: (text: string) => string | null
  onChoose: (text: string) => void
  onResume: () => void
}

export function BarcodeChoicePicker({
  choices,
  validate,
  onChoose,
  onResume,
}: BarcodeChoicePickerProps) {
  const [highlighted, setHighlighted] = useState<number | null>(null)
  const entries = choices.candidates.map((candidate) => ({
    ...candidate,
    reason: validate?.(candidate.text),
  }))
  const available = entries.filter((entry) => !entry.reason).length

  function highlight(index: number) {
    return {
      onFocus: () => setHighlighted(index),
      onBlur: () => setHighlighted(null),
      onPointerEnter: () => setHighlighted(index),
      onPointerLeave: () => setHighlighted(null),
    }
  }

  return (
    <section className="grid min-w-0 gap-2.5" aria-label="选择识别结果">
      <div className="flex items-center justify-between gap-2">
        <p role="status" className="text-sm font-medium">
          识别到 {entries.length} 个码，{available ? "点选要使用的码" : "均不适用"}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={onResume}>
          <RotateCcw aria-hidden="true" />
          重新扫码
        </Button>
      </div>
      <div className="flex justify-center overflow-hidden rounded-xl border bg-muted/50">
        <div
          className="relative"
          style={{
            width: `min(100%, ${38 * choices.aspectRatio}svh)`,
            aspectRatio: choices.aspectRatio,
          }}
        >
          <img src={choices.image} alt="识别到的标签画面" className="block size-full" />
          {entries.map(({ text, x, y, width, height, reason }, index) => (
            <button
              key={index}
              type="button"
              aria-label={`选择图中第 ${index + 1} 个码：${text}`}
              disabled={!!reason}
              onClick={() => onChoose(text)}
              {...highlight(index)}
              style={{
                left: `${x * 100}%`,
                top: `${y * 100}%`,
                width: `${width * 100}%`,
                height: `${height * 100}%`,
              }}
              className={cn(
                "absolute grid -translate-x-1/2 -translate-y-1/2 place-items-center rounded-sm outline-2 outline-offset-2 transition-colors",
                reason
                  ? "bg-background/50 outline-muted-foreground"
                  : "cursor-pointer bg-primary/10 outline-primary",
                highlighted === index && "z-10 bg-primary/30 ring-2 ring-background",
              )}
            >
              <span
                className={cn(
                  "absolute grid size-7 place-items-center rounded-full border-2 border-white text-sm font-bold shadow-md",
                  reason ? "bg-muted text-muted-foreground" : "bg-primary text-primary-foreground",
                )}
              >
                {index + 1}
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className="grid max-h-[26svh] gap-1.5 overflow-y-auto">
        {entries.map(({ text, format, reason }, index) => (
          <button
            key={index}
            type="button"
            disabled={!!reason}
            onClick={() => onChoose(text)}
            {...highlight(index)}
            className={cn(
              "flex min-h-11 items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left text-sm focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              reason ? "bg-muted/40 text-muted-foreground" : "cursor-pointer",
              highlighted === index && "border-primary bg-primary/5",
            )}
          >
            <span
              className={cn(
                "grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold",
                reason ? "bg-muted" : "bg-primary text-primary-foreground",
              )}
            >
              {index + 1}
            </span>
            <span className="min-w-0 flex-1">
              <bdi className={cn("block font-mono", reason ? "truncate" : "break-all")}>{text}</bdi>
              {reason && <span className="block text-xs">{reason}</span>}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {format === "QRCode" ? "二维码" : format}
            </span>
          </button>
        ))}
      </div>
    </section>
  )
}
