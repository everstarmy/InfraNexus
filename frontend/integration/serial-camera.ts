import { BarcodeFormat, QRCodeWriter } from "@zxing/library"
import type { Page } from "@playwright/test"

// Code 128-B test vector for OPT-128-B, including start, checksum and stop.
const code128Widths = "211214 133121 313121 213311 122132 123221 223211 311222 122132 131123 111341 2331112"

function labelRows(qrText?: string) {
  if (!qrText) {
    const widths = code128Widths.replaceAll(" ", "")
    return [Array.from(widths, (width, i) => (i % 2 ? "0" : "1").repeat(Number(width))).join("")]
  }
  const qr = new QRCodeWriter().encode(qrText, BarcodeFormat.QR_CODE, 0, 0, new Map())
  return Array.from({ length: qr.getHeight() }, (_, y) =>
    Array.from({ length: qr.getWidth() }, (_, x) => qr.get(x, y) ? "1" : "0").join(""))
}

// Render adjacent labels into the same image for both photo and camera tests.
async function labelImage(page: Page, labels: (string | undefined)[]) {
  return page.evaluate(matrices => {
    const canvas = document.createElement("canvas")
    const cellWidth = matrices.length === 1 ? 960 : 480
    canvas.width = cellWidth * matrices.length
    canvas.height = 640
    const ctx = canvas.getContext("2d")!
    ctx.fillStyle = "white"
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = "black"
    matrices.forEach((rows, i) => {
      const unit = Math.min(rows.length === 1 ? 4 : 8, Math.floor((cellWidth - 40) / rows[0].length))
      const rowHeight = rows.length === 1 ? 120 : unit
      const x0 = i * cellWidth + Math.floor((cellWidth - rows[0].length * unit) / 2)
      const y0 = Math.floor((canvas.height - rows.length * rowHeight) / 2)
      rows.forEach((row, y) => Array.from(row).forEach((pixel, x) => {
        if (pixel === "1") ctx.fillRect(x0 + x * unit, y0 + y * rowHeight, unit, rowHeight)
      }))
    })
    return canvas.toDataURL("image/png")
  }, labels.map(labelRows))
}

export async function installLabelCamera(page: Page, qrText?: string, ...otherLabels: (string | undefined)[]) {
  const url = await labelImage(page, [qrText, ...otherLabels])
  return page.evaluateHandle(async url => {
    const image = new Image()
    image.src = url
    await image.decode()
    const tracks: MediaStreamTrack[] = []
    const canvas = document.createElement("canvas")
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const ctx = canvas.getContext("2d")!
    const draw = () => ctx.drawImage(image, 0, 0)
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      draw()
      const stream = canvas.captureStream(12)
      const track = stream.getVideoTracks()[0]
      tracks.push(track)
      const timer = setInterval(() => {
        if (track.readyState === "ended") clearInterval(timer)
        else draw()
      }, 80)
      return stream
    } })
    return Object.assign(tracks, { image })
  }, url)
}

export async function qrLabelPhoto(page: Page, ...serials: string[]) {
  const url = await labelImage(page, serials)
  return { name: "label.png", mimeType: "image/png", buffer: Buffer.from(url.split(",")[1], "base64") }
}

export async function changeCameraLabel(
  page: Page,
  camera: Awaited<ReturnType<typeof installLabelCamera>>,
  ...labels: string[]
) {
  const url = await labelImage(page, labels)
  await camera.evaluate(async ({ image }, next) => {
    image.src = next
    await image.decode()
  }, url)
}
