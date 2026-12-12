import { useEffect, useEffectEvent, useRef, useState } from "react"
import type { BarcodeChoices } from "./barcode-reader"

export function useBarcodeRecognition(
  video: HTMLVideoElement | null,
  onCode: (value: string) => boolean,
  onMultiple: (choices: BarcodeChoices) => boolean | void,
  onLabelAbsent?: () => void,
) {
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const resumeAfter = useRef(0)
  const choose = useEffectEvent(onMultiple)
  const accept = useEffectEvent(onCode)
  const clearLabel = useEffectEvent(() => onLabelAbsent?.())

  useEffect(() => {
    setFailed(false)
    if (!video) return
    const preview = video
    const controller = new AbortController()
    const { signal } = controller
    let frameCallback: number | undefined
    let timer: ReturnType<typeof setTimeout>
    let previous = ""
    let stableFrames = 0
    let emptyFrames = 0
    let group: BarcodeChoices | null = null

    function handleFrame(result: string | BarcodeChoices | null) {
      // Allow another sample for labels still coming into focus. Keep coordinates
      // and pixels from one frame, even if the user moved between samples.
      if (group) {
        const best =
          result && typeof result !== "string" && result.candidates.length > group.candidates.length
            ? result
            : group
        group = null
        return choose(best) !== false
      }
      if (result === null) {
        stableFrames = 0
        if (++emptyFrames === 3) clearLabel()
        return false
      }
      if (typeof result !== "string") {
        stableFrames = 0
        emptyFrames = 0
        group = result
        return false
      }

      // Give a second label time to come into focus before filling a single value.
      emptyFrames = 0
      stableFrames = result === previous ? stableFrames + 1 : 1
      previous = result
      return stableFrames >= 3 && accept(result)
    }

    async function start() {
      const { createBarcodeReader } = await import("./barcode-reader")
      if (signal.aborted) return
      const decode = createBarcodeReader(signal)

      async function tick() {
        if (signal.aborted) return
        const result = await decode(preview)
        if (signal.aborted || handleFrame(result)) return
        timer = setTimeout(() => {
          if (preview.requestVideoFrameCallback) {
            frameCallback = preview.requestVideoFrameCallback(scan)
          } else {
            scan()
          }
        }, 140)
      }

      function scan() {
        void tick().catch(fail)
      }

      const delay = resumeAfter.current - performance.now()
      if (delay > 0) timer = setTimeout(scan, delay)
      else scan()
    }

    function fail() {
      if (!signal.aborted) setFailed(true)
      controller.abort()
    }

    void start().catch(fail)
    return () => {
      controller.abort()
      if (frameCallback !== undefined) preview.cancelVideoFrameCallback(frameCallback)
      clearTimeout(timer)
    }
  }, [video, attempt])

  function retry() {
    setAttempt((n) => n + 1)
  }

  function rescan() {
    // Leave time to move the camera before the same group can freeze the preview again.
    resumeAfter.current = performance.now() + 600
    retry()
  }

  return { failed, retry, rescan }
}
