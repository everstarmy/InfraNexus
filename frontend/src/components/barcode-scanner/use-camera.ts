import { useEffect, useState } from "react"

type CameraStatus = { phase: "starting" | "ready" | "paused" } | { phase: "error"; message: string }

function errorName(error: unknown): string {
  if (error instanceof Error || error instanceof DOMException) return error.name
  if (typeof error === "object" && error !== null && "name" in error) return String(error.name)
  return ""
}

function cameraError(error: unknown): string {
  switch (errorName(error)) {
    case "NotAllowedError":
    case "SecurityError":
      return "未获得摄像头权限。请在浏览器中允许相机访问后重试。"
    case "NotFoundError":
      return "未找到摄像头，可返回使用扫码枪或手工登记。"
    case "NotReadableError":
      return "摄像头正被占用，请关闭其他相机应用后重试。"
    default:
      return "无法启动摄像头，请重试或返回手工登记。"
  }
}

export function useCamera(video: HTMLVideoElement | null) {
  const [status, setStatus] = useState<CameraStatus>({ phase: "starting" })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!video) return
    const preview = video
    let stream: MediaStream | null = null
    let generation = 0
    function release() {
      generation++
      for (const track of stream?.getTracks() ?? []) {
        track.removeEventListener("ended", interrupted)
        track.stop()
      }
      stream = null
      preview.srcObject = null
    }
    function interrupted() {
      release()
      setStatus({ phase: "error", message: "摄像头已断开，请重试。" })
    }
    function pause() {
      release()
      setStatus({ phase: "paused" })
    }
    async function start() {
      if (document.visibilityState === "hidden") {
        pause()
        return
      }
      release()
      const current = generation
      if (!navigator.mediaDevices?.getUserMedia) {
        setStatus({
          phase: "error",
          message: window.isSecureContext
            ? "此浏览器无法调用摄像头，可返回使用扫码枪或手工登记。"
            : "请通过 HTTPS 打开页面以使用摄像头。",
        })
        return
      }
      setStatus({ phase: "starting" })
      try {
        const acquired = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
        })
        // Permission may be granted after the operator has closed or backgrounded the dialog.
        if (current !== generation) {
          acquired.getTracks().forEach((track) => track.stop())
          return
        }
        stream = acquired
        acquired.getVideoTracks().forEach((track) => track.addEventListener("ended", interrupted))
        preview.srcObject = acquired
        await preview.play()
        if (current === generation) setStatus({ phase: "ready" })
      } catch (error) {
        if (current !== generation) return
        release()
        setStatus({ phase: "error", message: cameraError(error) })
      }
    }
    void start()
    document.addEventListener("visibilitychange", start)
    window.addEventListener("pagehide", pause)
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) void start()
    }
    window.addEventListener("pageshow", resume)
    return () => {
      document.removeEventListener("visibilitychange", start)
      window.removeEventListener("pagehide", pause)
      window.removeEventListener("pageshow", resume)
      release()
    }
  }, [video, attempt])

  return { status, retry: () => setAttempt((n) => n + 1) }
}
