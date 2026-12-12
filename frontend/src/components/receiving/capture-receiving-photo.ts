export async function captureReceivingPhoto(
  video: HTMLVideoElement,
  serial: string,
): Promise<File> {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    throw new Error("相机画面尚未就绪，请稍后重试。")
  }
  const canvas = document.createElement("canvas")
  const scale = Math.min(1, 2048 / Math.max(video.videoWidth, video.videoHeight))
  canvas.width = Math.round(video.videoWidth * scale)
  canvas.height = Math.round(video.videoHeight * scale)
  const context = canvas.getContext("2d")
  if (!context) throw new Error("无法拍摄照片，请重试。")
  // Freeze this frame synchronously, before either the SN or the camera can change.
  context.drawImage(video, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.88),
  )
  if (!blob?.size || blob.type !== "image/jpeg" || blob.size > 10 * 1024 * 1024) {
    throw new Error("照片编码失败或超过 10 MiB，请重新拍摄。")
  }
  const name = serial.replace(/[^a-zA-Z0-9_.-]/g, "_")
  return new File([blob], name + ".jpg", { type: blob.type })
}
