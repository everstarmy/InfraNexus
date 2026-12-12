import { useEffect, useRef } from "react"

export function useScanFeedback() {
  const audio = useRef<AudioContext | null>(null)

  function stop() {
    const context = audio.current
    audio.current = null
    if (context) void context.close().catch(() => {})
  }
  useEffect(() => stop, [])

  // Unlock audio from the button gesture, before camera permissions or network I/O.
  function start() {
    try {
      audio.current ??= new AudioContext()
      void audio.current.resume().catch(() => {})
    } catch {
      // Visual confirmation is always available.
    }
  }

  function success() {
    try {
      navigator.vibrate?.(45)
      const context = audio.current
      if (context?.state !== "running") return
      const tone = context.createOscillator()
      const gain = context.createGain()
      tone.frequency.value = 880
      gain.gain.value = 0.06
      gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.14)
      tone.connect(gain).connect(context.destination)
      tone.start()
      tone.stop(context.currentTime + 0.15)
    } catch {
      // Optional device feedback must never turn a successful write into a retry.
    }
  }

  return { start, stop, success }
}
