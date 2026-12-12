import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader"
import readerUrl from "zxing-wasm/reader/zxing_reader.wasm?url"

// Serve the decoder alongside the app, including on internal warehouse networks.
prepareZXingModule({ overrides: { locateFile: () => readerUrl } })

export async function decodeBarcodes(pixels: ImageData) {
  const { width: w, height: h } = pixels
  const results = await readBarcodes(pixels, {
    formats: ["QRCode", "DataMatrix", "Code128", "Code39", "Code93", "EAN8", "EAN13", "ITF"],
    textMode: "Plain",
  })
  return results
    .filter((result) => result.isValid && result.text)
    .map((result) => {
      const points = Object.values(result.position)
      const xs = points.map((point) => point.x / w)
      const ys = points.map((point) => point.y / h)
      const left = Math.min(...xs)
      const top = Math.min(...ys)
      const width = Math.max(...xs) - left
      const height = Math.max(...ys) - top
      return {
        text: result.text,
        format: result.format,
        x: left + width / 2,
        y: top + height / 2,
        width,
        height,
      }
    })
}

export type BarcodeCandidate = Awaited<ReturnType<typeof decodeBarcodes>>[number]
