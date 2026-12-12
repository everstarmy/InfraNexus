// @vitest-environment happy-dom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BarcodeScanButton } from "./barcode-scan-button"
import { useBarcodeRecognition } from "./use-barcode-recognition"

const { decode, retryCamera, useCameraMock } = vi.hoisted(() => ({
  decode: vi.fn(),
  retryCamera: vi.fn(),
  useCameraMock: vi.fn(),
}))

vi.mock("./use-camera", () => ({
  useCamera: (video: HTMLVideoElement | null) => useCameraMock(video),
}))
vi.mock("./barcode-reader", () => ({ createBarcodeReader: () => decode }))

describe("BarcodeScanButton & useBarcodeRecognition", () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    decode.mockReset()
    retryCamera.mockReset()
    useCameraMock.mockReset()
    useCameraMock.mockReturnValue({ status: { phase: "ready" }, retry: retryCamera })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  function findButton(label: string) {
    return Array.from(document.body.querySelectorAll("button")).find((el) =>
      el.textContent?.includes(label),
    )
  }

  it("returns the exact QR payload without applying serial-number rules", async () => {
    const onScan = vi.fn()
    const payload = "  https://example.test/设备?label=MiXeD  "
    decode.mockReturnValue(payload)

    await act(async () => root.render(<BarcodeScanButton onScan={onScan} />))
    await act(async () => host.querySelector("button")!.click())
    await act(async () => vi.advanceTimersByTimeAsync(400))

    expect(onScan).toHaveBeenCalledExactlyOnceWith(payload)
  })

  it("keeps the original value when a second code appears during single-code confirmation", async () => {
    const onScan = vi.fn()
    decode.mockReturnValueOnce("ONE").mockReturnValueOnce("ONE").mockReturnValue({
      image: "data:image/png;base64,AA==",
      aspectRatio: 1.5,
      candidates: [
        { text: "ONE", format: "QRCode", x: 0.25, y: 0.5, width: 0.2, height: 0.3 },
        { text: "TWO", format: "QRCode", x: 0.75, y: 0.5, width: 0.2, height: 0.3 },
      ],
    })
    await act(async () => root.render(<BarcodeScanButton onScan={onScan} />))
    await act(async () => host.querySelector("button")!.click())
    await act(async () => vi.advanceTimersByTimeAsync(900))
    expect(onScan).not.toHaveBeenCalled()
    expect(decode).toHaveBeenCalledTimes(4)
    expect(findButton("TWO")).toBeDefined()
    expect(useCameraMock.mock.lastCall?.[0]).toBeNull()

    decode.mockReturnValue("RESCANNED")
    await act(async () => findButton("重新扫码")!.click())
    expect(findButton("TWO")).toBeUndefined()
    await act(async () => vi.advanceTimersByTimeAsync(1000))
    expect(onScan).toHaveBeenCalledExactlyOnceWith("RESCANNED")
  })

  it("ignores a pending camera result after switching to a photo", async () => {
    const onScan = vi.fn()
    let finish!: (value: string) => void
    decode.mockReturnValue(new Promise<string>(resolve => { finish = resolve }))
    await act(async () => root.render(<BarcodeScanButton onScan={onScan} />))
    await act(async () => host.querySelector("button")!.click())
    const input = document.body.querySelector('input[type="file"]') as HTMLInputElement
    await act(async () => input.click())
    await act(async () => finish("STALE"))
    await act(async () => vi.advanceTimersByTimeAsync(1000))
    expect(decode).toHaveBeenCalledTimes(1)
    expect(onScan).not.toHaveBeenCalled()
    expect(findButton("返回实时扫码")).toBeDefined()
  })

  it("shows a single status on validation rejection and clears after 3 empty frames", async () => {
    const onScan = vi.fn()
    decode.mockReturnValue("https://example.test/not-serial")

    await act(async () =>
      root.render(
        <BarcodeScanButton
          onScan={onScan}
          validate={(text) => (/^[A-Z0-9-]+$/.test(text) ? null : "请改扫序列号标签")}
        />,
      ),
    )
    await act(async () => host.querySelector("button")!.click())
    await act(async () => vi.advanceTimersByTimeAsync(320))

    expect(onScan).not.toHaveBeenCalled()
    const statuses = document.body.querySelectorAll('[role="status"]')
    expect(statuses).toHaveLength(1)
    expect(statuses[0].textContent).toContain("请改扫序列号标签")

    decode.mockReturnValue(null)
    await act(async () => vi.advanceTimersByTimeAsync(600))

    expect(document.body.querySelectorAll('[role="status"]')).toHaveLength(0)
  })

  it("restores live camera when the native file picker is canceled", async () => {
    const onScan = vi.fn()
    decode.mockReturnValue(null)

    await act(async () => root.render(<BarcodeScanButton onScan={onScan} />))
    await act(async () => host.querySelector("button")!.click())

    const videoEl = document.body.querySelector("video")
    expect(videoEl).not.toBeNull()
    expect(useCameraMock.mock.lastCall?.[0]).toBe(videoEl)

    const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement
    expect(fileInput.hasAttribute("capture")).toBe(false)

    await act(async () => fileInput.click())
    expect(useCameraMock.mock.lastCall?.[0]).toBeNull()
    expect(findButton("返回实时扫码")).toBeDefined()

    await act(async () => {
      fileInput.dispatchEvent(new Event("cancel"))
    })
    expect(useCameraMock.mock.lastCall?.[0]).toBe(videoEl)
    expect(findButton("返回实时扫码")).toBeUndefined()
  })

  it("clears stale validationError on photo upload, revokes Blob URL immediately, and decodes photo", async () => {
    const onScan = vi.fn()
    decode.mockReturnValue("BAD-CODE")
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-label")
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
    const originalDecode = HTMLImageElement.prototype.decode
    Object.defineProperty(HTMLImageElement.prototype, "decode", {
      configurable: true,
      value: vi.fn().mockResolvedValue(undefined),
    })

    try {
      await act(async () =>
        root.render(
          <BarcodeScanButton
            onScan={onScan}
            validate={(text) => (text.startsWith("BAD") ? "无效标签格式" : null)}
          />,
        ),
      )
      await act(async () => host.querySelector("button")!.click())
      await act(async () => vi.advanceTimersByTimeAsync(320))
      expect(document.body.querySelector('[role="status"]')?.textContent).toContain("无效标签格式")

      const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement
      await act(async () => fileInput.click())

      decode.mockReturnValueOnce(null)
      const firstFile = new File(["img"], "first.png", { type: "image/png" })
      Object.defineProperty(fileInput, "files", { configurable: true, value: [firstFile] })
      await act(async () => {
        fileInput.dispatchEvent(new Event("change", { bubbles: true }))
      })

      expect(createObjectURL).toHaveBeenCalledWith(firstFile)
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-label")
      const statuses = document.body.querySelectorAll('[role="status"]')
      expect(statuses).toHaveLength(1)
      expect(statuses[0].textContent).toContain("未识别到标签")
      expect(statuses[0].textContent).not.toContain("无效标签格式")

      decode.mockReturnValueOnce("VALID-SN-01")
      const secondFile = new File(["img2"], "second.png", { type: "image/png" })
      Object.defineProperty(fileInput, "files", { configurable: true, value: [secondFile] })
      await act(async () => {
        fileInput.dispatchEvent(new Event("change", { bubbles: true }))
      })

      expect(onScan).toHaveBeenCalledExactlyOnceWith("VALID-SN-01")
      expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    } finally {
      Object.defineProperty(HTMLImageElement.prototype, "decode", {
        configurable: true,
        value: originalDecode,
      })
    }
  })

  it("ignores a photo result that arrives after returning to live scanning", async () => {
    const onScan = vi.fn()
    let finishPhoto!: (code: string) => void
    const pending = new Promise<string>(resolve => { finishPhoto = resolve })
    decode.mockImplementation(source => source instanceof HTMLImageElement ? pending : null)
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:pending-photo")
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
    vi.spyOn(HTMLImageElement.prototype, "decode").mockResolvedValue()
    await act(async () => root.render(<BarcodeScanButton onScan={onScan} />))
    await act(async () => host.querySelector("button")!.click())
    const input = document.body.querySelector('input[type="file"]') as HTMLInputElement
    Object.defineProperty(input, "files", { value: [new File(["img"], "slow.png")] })
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })) })
    await act(async () => findButton("返回实时扫码")!.click())
    await act(async () => finishPhoto("STALE-SN"))
    expect(onScan).not.toHaveBeenCalled()
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()
  })

  it("renders a single alert with prominent photo input on camera error and supports restart", async () => {
    const onScan = vi.fn()
    useCameraMock.mockReturnValue({
      status: { phase: "error", message: "未获得摄像头权限。请在浏览器中允许相机访问后重试。" },
      retry: retryCamera,
    })

    await act(async () => root.render(<BarcodeScanButton onScan={onScan} />))
    await act(async () => host.querySelector("button")!.click())

    const alerts = document.body.querySelectorAll('[role="alert"]')
    expect(alerts).toHaveLength(1)
    expect(alerts[0].textContent).toContain("未获得摄像头权限")
    expect(document.body.textContent).toContain("拍摄或选择标签照片识别")

    const restartBtn = findButton("重启摄像头")
    expect(restartBtn).toBeDefined()
    await act(async () => restartBtn!.click())
    expect(retryCamera).toHaveBeenCalledOnce()
  })

  it("resets recognition failed state when video transitions to null and back", async () => {
    const onCode = vi.fn(() => true)
    function Harness({ video }: { video: HTMLVideoElement | null }) {
      const { failed } = useBarcodeRecognition(video, onCode, vi.fn())
      return <span data-testid="failed">{String(failed)}</span>
    }

    const fakeVideo = document.createElement("video")
    decode.mockImplementation(() => {
      throw new Error("canvas read failed")
    })

    await act(async () => root.render(<Harness video={fakeVideo} />))
    expect(host.querySelector('[data-testid="failed"]')?.textContent).toBe("true")

    await act(async () => root.render(<Harness video={null} />))
    expect(host.querySelector('[data-testid="failed"]')?.textContent).toBe("false")

    decode.mockReturnValue("RECOVERED-SN")
    await act(async () => root.render(<Harness video={fakeVideo} />))
    await act(async () => vi.advanceTimersByTimeAsync(320))
    expect(host.querySelector('[data-testid="failed"]')?.textContent).toBe("false")
    expect(onCode).toHaveBeenCalledExactlyOnceWith("RECOVERED-SN")
  })

  it("closes the dialog when disabled becomes true", async () => {
    const onScan = vi.fn()
    await act(async () => root.render(<BarcodeScanButton onScan={onScan} />))
    await act(async () => host.querySelector("button")!.click())
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()

    await act(async () => root.render(<BarcodeScanButton onScan={onScan} disabled />))
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(host.querySelector("button")!.disabled).toBe(true)
  })
})
