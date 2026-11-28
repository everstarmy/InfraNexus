import { useState } from "react"
import { Check, ChevronsUpDown, Loader2, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"

export interface ComboboxOption {
  id: string
  label: string
  detail?: string
  badge?: string
  disabled?: boolean
}

export function AsyncComboboxSelect({
  id,
  ariaLabel,
  placeholder,
  searchPlaceholder,
  value,
  valueLabel,
  options,
  loading = false,
  error,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  onRetry,
  search,
  onSearch,
  onChange,
  onOpenChange,
  allowClear = false,
  disabled = false,
  size = "default",
  emptyText = "暂无匹配选项",
  "aria-invalid": ariaInvalid,
  className,
}: {
  id?: string
  ariaLabel: string
  placeholder: string
  searchPlaceholder?: string
  value?: string
  valueLabel?: string
  options: ComboboxOption[]
  loading?: boolean
  error?: unknown
  hasMore?: boolean
  loadingMore?: boolean
  onLoadMore?: () => void
  onRetry?: () => void
  search: string
  onSearch: (next: string) => void
  onChange: (id: string | null) => void
  onOpenChange?: (open: boolean) => void
  allowClear?: boolean
  disabled?: boolean
  size?: "default" | "sm"
  emptyText?: string
  "aria-invalid"?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)

  function handleOpenChange(next: boolean) {
    setOpen(next)
    if (!next) onSearch("")
    onOpenChange?.(next)
  }

  const matched = value ? options.find((opt) => opt.id === value) : undefined
  const display = matched?.label || valueLabel || ""
  const showClear = Boolean(allowClear && value && !disabled)

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <div className={cn("relative flex w-full min-w-0 items-center", className)}>
        <PopoverTrigger
          render={
            <Button
              id={id}
              type="button"
              variant="outline"
              size={size}
              disabled={disabled}
              aria-label={ariaLabel}
              aria-invalid={ariaInvalid}
              title={display || placeholder}
              className={cn(
                "w-full min-w-0 justify-between gap-2 bg-background font-normal",
                size === "sm" && "text-xs",
                showClear && "pr-8",
                !display && "text-muted-foreground",
              )}
            />
          }
        >
          <span className="truncate text-left">{display || placeholder}</span>
          {!showClear && <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />}
        </PopoverTrigger>

        {showClear && (
          <button
            type="button"
            aria-label={`清除${ariaLabel}`}
            onClick={(e) => {
              e.stopPropagation()
              onChange(null)
              handleOpenChange(false)
            }}
            className="absolute right-2 flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>

      <PopoverContent
        align="start"
        sideOffset={4}
        className="w-(--anchor-width) min-w-60 max-w-[calc(100vw-2rem)] p-0"
      >
        <Command shouldFilter={false}>
          <CommandInput
            placeholder={searchPlaceholder ?? `搜索${ariaLabel}…`}
            aria-label={`搜索${ariaLabel}`}
            value={search}
            onValueChange={onSearch}
          />
          <CommandList className="max-h-60">
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" />
                <span>加载中…</span>
              </div>
            ) : error ? (
              <div className="flex flex-col items-center gap-2 p-4 text-center text-xs text-destructive">
                <span>加载失败</span>
                {onRetry && (
                  <Button type="button" size="xs" variant="outline" onClick={onRetry}>
                    重试
                  </Button>
                )}
              </div>
            ) : options.length === 0 ? (
              <CommandEmpty className="py-5 text-xs text-muted-foreground">{emptyText}</CommandEmpty>
            ) : (
              <CommandGroup>
                {options.map((opt) => {
                  const selected = Boolean(value && opt.id === value)
                  return (
                    <CommandItem
                      key={opt.id}
                      value={opt.id}
                      disabled={opt.disabled}
                      onSelect={() => {
                        if (opt.disabled) return
                        onChange(opt.id)
                        handleOpenChange(false)
                      }}
                      className="flex items-center justify-between gap-2 py-1.5 text-xs"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        <Check
                          className={cn(
                            "size-3.5 shrink-0 text-primary",
                            selected ? "opacity-100" : "opacity-0",
                          )}
                        />
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate font-medium text-foreground">{opt.label}</span>
                          {opt.detail && (
                            <span className="truncate text-[11px] text-muted-foreground">
                              {opt.detail}
                            </span>
                          )}
                        </div>
                      </div>
                      {opt.badge && (
                        <Badge variant="secondary" className="shrink-0 font-mono text-[10px]">
                          {opt.badge}
                        </Badge>
                      )}
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            )}

            {hasMore && onLoadMore && (
              <div className="border-t p-1">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="w-full text-xs text-muted-foreground"
                  disabled={loadingMore}
                  onClick={onLoadMore}
                >
                  {loadingMore ? "正在加载更多…" : "加载更多"}
                </Button>
              </div>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
