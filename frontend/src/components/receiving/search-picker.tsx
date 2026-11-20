import { useState, type ReactNode } from "react"
import { ChevronsUpDown } from "lucide-react"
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

export function SearchPicker({
  id,
  label,
  valueLabel,
  options,
  onSelect,
  search,
  onSearch,
  footer,
  message,
  disabled,
}: {
  id?: string
  label: string
  valueLabel?: string
  options: { id: string; label: string; detail?: string; keywords?: string[] }[]
  onSelect: (id: string) => void
  search?: string
  onSearch?: (search: string) => void
  footer?: ReactNode
  message?: ReactNode
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            id={id}
            className="w-full min-w-0 justify-between"
          />
        }
      >
        <span className="truncate">{valueLabel || label}</span>
        <ChevronsUpDown className="size-4 shrink-0" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--anchor-width) max-w-[calc(100vw-2rem)] p-0">
        <Command shouldFilter={!onSearch}>
          <CommandInput placeholder={label} aria-label={label} value={search} onValueChange={onSearch} />
          <CommandList>
            {message || (
              <>
                <CommandEmpty>未找到匹配项</CommandEmpty>
                <CommandGroup>
                  {options.map((option) => (
                    <CommandItem
                      key={option.id}
                      value={option.id}
                      keywords={[option.label, option.detail ?? "", ...(option.keywords ?? [])]}
                      onSelect={() => {
                        setOpen(false)
                        onSelect(option.id)
                      }}
                    >
                      <span className="min-w-0">
                        <span className="block break-words">{option.label}</span>
                        {option.detail && (
                          <span className="block text-xs text-muted-foreground">{option.detail}</span>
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
    </Popover>
  )
}
