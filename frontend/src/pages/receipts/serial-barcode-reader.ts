import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  HTMLCanvasElementLuminanceSource,
  HybridBinarizer,
  MultiFormatReader,
  NotFoundException,
} from "@zxing/library"

export function createSerialBarcodeReader() {
  const reader = new MultiFormatReader()
  reader.setHints(
    new Map([
      [
        DecodeHintType.POSSIBLE_FORMATS,
        [
          BarcodeFormat.CODE_128,
          BarcodeFormat.CODE_39,
          BarcodeFormat.CODE_93,
          BarcodeFormat.QR_CODE,
          BarcodeFormat.DATA_MATRIX,
        ],
      ],
    ]),
  )
  const canvas = document.createElement("canvas")
  const context = canvas.getContext("2d", { willReadFrequently: true })
  if (!context) throw new Error("无法读取相机画面")

  return (video: HTMLVideoElement): string | null => {
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null
    // Sample the center of the frame to isolate the SN from nearby part/packing labels.
    const width = video.videoWidth
    const height = Math.min(video.videoHeight, Math.round(width * 0.55))
    const scale = Math.min(1, 1152 / width)
    const targetWidth = Math.round(width * scale)
    const targetHeight = Math.round(height * scale)
    if (canvas.width !== targetWidth) canvas.width = targetWidth
    if (canvas.height !== targetHeight) canvas.height = targetHeight
    context.drawImage(
      video,
      0,
      (video.videoHeight - height) / 2,
      width,
      height,
      0,
      0,
      targetWidth,
      targetHeight,
    )
    const pixels = new HTMLCanvasElementLuminanceSource(canvas)
    try {
      return reader.decodeWithState(new BinaryBitmap(new HybridBinarizer(pixels))).getText()
    } catch (error) {
      if (error instanceof NotFoundException) return null
      throw error
    }
  }
}
