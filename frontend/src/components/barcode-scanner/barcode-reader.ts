import type { BarcodeCandidate } from "./decode-barcodes"

export interface BarcodeChoices {
  image: string
  aspectRatio: number
  candidates: BarcodeCandidate[]
}

// One frame at a time. The canvas stays on the page for the exact matching snapshot.
function createWorker(signal: AbortSignal) {
  try {
    const worker = new Worker(new URL("./barcode.worker.ts", import.meta.url), { type: "module" })
    signal.addEventListener("abort", () => worker.terminate(), { once: true })
    return worker
  } catch {
    return null
  }
}

function readFrame(worker: Worker, frame: ImageData, signal: AbortSignal) {
  return new Promise<BarcodeCandidate[]>((resolve, reject) => {
    function cancel() {
      reject(signal.reason)
    }
    signal.addEventListener("abort", cancel, { once: true })
    worker.onmessage = ({ data }: MessageEvent<BarcodeCandidate[] | null>) => {
      signal.removeEventListener("abort", cancel)
      if (data) resolve(data)
      else reject(new Error("无法解码"))
    }
    worker.onmessageerror = worker.onerror = () => {
      signal.removeEventListener("abort", cancel)
      reject(new Error("无法启动识别线程"))
    }
    worker.postMessage(frame, [frame.data.buffer])
  })
}

export function createBarcodeReader(signal: AbortSignal) {
  const canvas = document.createElement("canvas")
  const context = canvas.getContext("2d", { willReadFrequently: true })
  if (!context) throw new Error("无法读取扫码画面")

  let worker = createWorker(signal)
  return async (
    source: HTMLVideoElement | HTMLImageElement,
  ): Promise<string | BarcodeChoices | null> => {
    signal.throwIfAborted()
    const live = source instanceof HTMLVideoElement
    if (live && source.readyState < 2) return null
    const width = live ? source.videoWidth : source.naturalWidth
    const height = live ? source.videoHeight : source.naturalHeight
    if (!width || !height) return null
    const scale = Math.min(1, (live ? 1152 : 2048) / Math.max(width, height))
    const w = Math.max(1, Math.round(width * scale))
    const h = Math.max(1, Math.round(height * scale))
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
    context.fillStyle = "white"
    context.fillRect(0, 0, w, h)
    context.drawImage(source, 0, 0, w, h)
    const getPixels = () => context.getImageData(0, 0, w, h)
    let candidates: BarcodeCandidate[] | undefined
    if (worker) {
      try {
        candidates = await readFrame(worker, getPixels(), signal)
      } catch {
        signal.throwIfAborted()
        worker.terminate()
        worker = null
      }
    }
    if (!candidates) {
      // Some embedded browsers block module workers. Decode the same canvas locally.
      const { decodeBarcodes } = await import("./decode-barcodes")
      signal.throwIfAborted()
      candidates = await decodeBarcodes(getPixels())
    }
    signal.throwIfAborted()
    if (candidates.length < 2) return candidates[0]?.text ?? null
    // Group nearby centers into rows so small pixel offsets on the same label
    // don't cause the marker on the right to be numbered before the left.
    const row = (y: number) => Math.round(y * 20)
    candidates.sort((a, b) => row(a.y) - row(b.y) || a.x - b.x || a.y - b.y)
    return { image: canvas.toDataURL("image/jpeg", 0.9), aspectRatio: w / h, candidates }
  }
}
