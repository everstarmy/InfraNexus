import type React from "react"
import { Info, type LucideIcon } from "lucide-react"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

export function PageHeader({
  title,
  description,
  helpText,
  meta,
  icon: _icon,
  badge,
  actions,
  variant = "page",
  className,
}: {
  title: string
  description?: React.ReactNode
  helpText?: string
  meta?: React.ReactNode
  /** @deprecated Icons are omitted in INDS v3 headers. */
  icon?: LucideIcon
  badge?: React.ReactNode
  actions?: React.ReactNode
  variant?:"page"|"card"
  className?: string
}) {
  void _icon
  const isCard = variant === "card"
  return (
    <div
      className={cn(
"flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between",
        isCard && "shrink-0",
        className,
      )}
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h1
            className={cn(
"min-w-0 font-semibold tracking-[-0.02em] text-foreground break-words [overflow-wrap:anywhere]",
              isCard ? "text-[17px] leading-7 sm:text-[18px]": "text-lg leading-7 sm:text-xl",
            )}
          >
            {title}
          </h1>
          {helpText && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={`${title}说明`}
                    className="inline-flex size-5 shrink-0 cursor-help items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                  />
                }
              >
                <Info className="size-3.5"/>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="max-w-xs text-xs leading-relaxed">
                {helpText}
              </TooltipContent>
            </Tooltip>
          )}
          {badge}
          {meta && (
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] text-muted-foreground tabular-nums">
              {meta}
            </span>
          )}
        </div>
        {!isCard && description && (
          <p className="text-[13px] text-muted-foreground break-words">{description}</p>
        )}
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
      )}
    </div>
  )
}
