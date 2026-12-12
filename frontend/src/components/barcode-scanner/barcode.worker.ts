import { decodeBarcodes } from "./decode-barcodes"

self.onmessage = async ({ data }: MessageEvent<ImageData>) => {
  try {
    self.postMessage(await decodeBarcodes(data))
  } catch {
    self.postMessage(null)
  }
}
