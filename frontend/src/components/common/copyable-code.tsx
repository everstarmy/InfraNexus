import * as React from "react"
import { Link } from "react-router-dom"
import { Check, Copy } from "lucide-react"
import { cn } from "@/lib/utils"

/**
 * Condenses long prefix-hex/UUID identifiers such as
 * `RCV-8ff8c690d92f43e0889f441f4c49bfb0` -> `RCV-8ff8c6…49bfb0`
 * while preserving the complete value for tooltip and one-click copy.
 */
export function formatCompactCode(value: string, maxLength = 20): string {
  if (!value || value.length <= maxLength) return value
  const prefixMatch = value.match(/^([A-Z0-9]{2,6}-)([0-9a-fA-F-]{16,})$/)
  if (prefixMatch) {
    const [, prefix, rest] = prefixMatch
    return `${prefix}${rest.slice(0, 6)}…${rest.slice(-5)}`
  }
  const head = Math.max(6, Math.floor((maxLength - 1) * 0.6))
  const tail = Math.max(4, maxLength - 1 - head)
  return `${value.slice(0, head)}…${value.slice(-tail)}`
}

export interface CopyableCodeProps {
  value: string
  /** Optional custom visible text; defaults to compacted `value` when `compact` is true. */
  display?: string
  /** Automatically shorten long UUID/hex-like identifiers (default: true). */
  compact?: boolean
  /** Optional navigation route rendered as a primary link. */
  to?: string
  /** Optional click handler rendered as a primary inline button. */
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void
  /** Highlight with primary accent text (default: true when clickable/linked). */
  accent?: boolean
  className?: string
}

export function CopyableCode({
  value,
  display,
  compact = true,
  to,
  onClick,
  accent,
  className,
}: CopyableCodeProps) {
  const [copied, setCopied] = React.useState(false)
  const timerRef = React.useRef<number | null>(null)

  React.useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  const label = display ?? (compact ? formatCompactCode(value) : value)
  const isAccent = accent ?? Boolean(to || onClick)

  const handleCopy = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    event.preventDefault()
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setCopied(false), 1400)
    } catch {
      // Ignore clipboard permission errors in restricted contexts.
    }
  }

  const textClass = cn(
"truncate font-mono text-xs tabular-nums",
    isAccent ? "font-medium text-primary hover:underline": "text-foreground",
  )

  return (
    <span
      className={cn("group/code inline-flex max-w-full min-w-0 items-center gap-1", className)}
      title={value}
    >
      {to ? (
        <Link to={to} className={textClass} onClick={(e) => e.stopPropagation()}>
          {label}
        </Link>
      ) : onClick ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onClick(e)
          }}
          className={cn(textClass, "cursor-pointer text-left")}
        >
          {label}
        </button>
      ) : (
        <span className={textClass}>{label}</span>
      )}
      <button
        type="button"
        onClick={handleCopy}
        aria-label={`复制 ${value}`}
        title={copied ? "已复制": "复制完整编号"}
        className={cn(
"inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-primary",
          copied
            ? "opacity-100 text-success"
            :"opacity-0 group-hover/code:opacity-100 [@media(hover:none)]:opacity-70",
        )}
      >
        {copied ? <Check className="size-3"/> : <Copy className="size-3"/>}
      </button>
    </span>
  )
}
