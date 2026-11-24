import { useId, useState, type ReactNode } from "react"
import { ChevronsUpDown, X } from "lucide-react"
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

export function SearchPicker({
  id,
  label,
  valueLabel,
  selectedId,
  options,
  onSelect,
  onClear,
  clearLabel,
  search,
  onSearch,
  footer,
  message,
  disabled,
  disabledReason,
  onOpenChange,
}: {
  id?: string
  label: string
  valueLabel?: string
  selectedId?: string
  options: { id: string; label: string; detail?: string; keywords?: string[] }[]
  onSelect: (id: string) => void
  onClear?: () => void
  clearLabel?: string
  search?: string
  onSearch?: (search: string) => void
  footer?: ReactNode
  message?: ReactNode
  disabled?: boolean
  disabledReason?: string
  onOpenChange?: (open: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const reasonId = useId()
  function changeOpen(next: boolean) {
    setOpen(next)
    onOpenChange?.(next)
  }
  const showClear = Boolean(onClear && selectedId && !disabled)
  const describedBy = disabled && disabledReason ? reasonId : undefined
  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <div className="relative w-full min-w-0">
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              id={id}
              title={disabled && disabledReason ? disabledReason : valueLabel || label}
              aria-describedby={describedBy}
              className="w-full min-w-0 justify-between font-normal"
            />
          }
        >
          <span className={cn("truncate text-left", showClear && "pr-5")}>
            {valueLabel || label}
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
        </PopoverTrigger>
        {showClear && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="absolute top-1 right-7 text-muted-foreground"
            aria-label={clearLabel ?? `清除${label}`}
            onClick={(event) => {
              event.stopPropagation()
              onClear?.()
              changeOpen(false)
            }}
          >
            <X />
          </Button>
        )}
        <PopoverContent
          align="start"
          className="w-(--anchor-width) min-w-64 max-w-[calc(100vw-2rem)] p-0"
        >
          <Command shouldFilter={!onSearch}>
            <CommandInput
              placeholder={label}
              aria-label={label}
              value={search}
              onValueChange={onSearch}
            />
            <CommandList>
              {message || (
                <>
                  <CommandEmpty>未找到匹配项</CommandEmpty>
                  <CommandGroup>
                    {options.map((option) => (
                      <CommandItem
                        key={option.id}
                        value={option.id}
                        data-checked={
                          selectedId && option.id === selectedId ? "true" : undefined
                        }
                        keywords={[option.label, option.detail ?? "", ...(option.keywords ?? [])]}
                        onSelect={() => {
                          changeOpen(false)
                          onSelect(option.id)
                        }}
                      >
                        <span className="min-w-0">
                          <span className="block break-words">{option.label}</span>
                          {option.detail && (
                            <span className="block text-xs text-muted-foreground">
                              {option.detail}
                            </span>
                          )}
                        </span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </>
              )}
            </CommandList>
            {footer}
          </Command>
        </PopoverContent>
        {disabled && disabledReason && (
          <span id={reasonId} className="sr-only">
            {disabledReason}
          </span>
        )}
      </div>
    </Popover>
  )
}
