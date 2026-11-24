import { useMemo, useState, type UIEvent } from "react"
import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { ChevronsUpDown, X } from "lucide-react"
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
import { Spinner } from "@/components/ui/spinner"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { getErrorStatus } from "@/lib/api-error"
import { queryKeys } from "@/lib/query-keys"
import { cn } from "@/lib/utils"
import type { AssetDeviceCategory } from "@/services/assets"
import { deviceModelsService, type CatalogModelDTO } from "@/services/receiving-models"

export interface DeviceModelPickerProps {
  value: string | null | undefined
  onChange: (id: string | null, model?: CatalogModelDTO) => void
  category?: AssetDeviceCategory
  placeholder?: string
  emptyOptionLabel?: string
  allowClear?: boolean
  disabled?: boolean
  className?: string
  "aria-label"?: string
}

export function DeviceModelPicker({
  value,
  onChange,
  category,
  placeholder = "请选择设备型号",
  emptyOptionLabel = "全部设备型号",
  allowClear = true,
  disabled = false,
  className,
  "aria-label": ariaLabel,
}: DeviceModelPickerProps) {
  const normalizedValue = value && value.trim() ? value : null
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState("")
  const [selectedModel, setSelectedModel] = useState<CatalogModelDTO | null>(null)

  const keyword = useDebouncedValue(search.trim(), 250)

  const listQuery = useInfiniteQuery({
    queryKey: queryKeys.deviceModels({
      picker: true,
      category,
      search: keyword || undefined,
    }),
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      deviceModelsService.list(
        {
          category,
          search: keyword || undefined,
          page: pageParam,
          page_size: 20,
        },
        signal,
      ),
    getNextPageParam: (lastPage) => {
      const { page, page_size, total } = lastPage.data
      return page * page_size < total ? page + 1 : undefined
    },
    enabled: open && !disabled,
    staleTime: 30 * 1000,
    retry: false,
  })

  const items = useMemo(() => {
    const pages = listQuery.data?.pages ?? []
    const seen = new Set<string>()
    const merged: CatalogModelDTO[] = []
    for (const page of pages) {
      for (const item of page.data.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id)
          merged.push(item)
        }
      }
    }
    return merged
  }, [listQuery.data])

  const total = listQuery.data?.pages[0]?.data.total ?? 0
  const matchedInList = useMemo(
    () => (normalizedValue ? (items.find((item) => item.id === normalizedValue) ?? null) : null),
    [items, normalizedValue],
  )
  const cachedChoice =
    normalizedValue && selectedModel?.id === normalizedValue ? selectedModel : null
  const resolvedLocal = matchedInList ?? cachedChoice

  const detailQuery = useQuery({
    queryKey: queryKeys.deviceModel(normalizedValue ?? ""),
    queryFn: ({ signal }) => deviceModelsService.get(normalizedValue!, signal),
    enabled: Boolean(normalizedValue) && !resolvedLocal && !disabled,
    staleTime: 60 * 1000,
    retry: false,
  })

  const forbidden = getErrorStatus(listQuery.error) === 403
  const showEmptyOption = Boolean(emptyOptionLabel) && !search.trim()

  const displayLabel = normalizedValue
    ? resolvedLocal?.name ||
      detailQuery.data?.data.name ||
      (detailQuery.isFetching ? "加载中…" : normalizedValue)
    : (emptyOptionLabel || placeholder)

  const handleOpenChange = (nextOpen: boolean) => {
    if (disabled) return
    setOpen(nextOpen)
    if (!nextOpen) {
      setSearch("")
    }
  }

  const handleSelectModel = (model: CatalogModelDTO) => {
    setSelectedModel(model)
    onChange(model.id, model)
    setOpen(false)
    setSearch("")
  }

  const handleClear = () => {
    setSelectedModel(null)
    onChange(null)
    setOpen(false)
    setSearch("")
  }

  const handleListScroll = (e: UIEvent<HTMLDivElement>) => {
    if (!listQuery.hasNextPage || listQuery.isFetchingNextPage) return
    const el = e.currentTarget
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) {
      void listQuery.fetchNextPage()
    }
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <div className={cn("relative", className)}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              aria-label={ariaLabel}
              className="h-8 w-full justify-between gap-2 px-2.5 font-normal"
            />
          }
        >
          <span
            className={cn(
              "truncate text-left",
              allowClear && normalizedValue && !disabled && "pr-5",
              !normalizedValue && !emptyOptionLabel && "text-muted-foreground",
            )}
          >
            {displayLabel}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
        </PopoverTrigger>
        {allowClear && normalizedValue && !disabled && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="absolute top-1 right-7 text-muted-foreground"
            onClick={(e) => {
              e.stopPropagation()
              handleClear()
            }}
            aria-label="清除设备型号"
          >
            <X />
          </Button>
        )}

        <PopoverContent align="start" className="w-(--anchor-width) min-w-64 p-0">
          <Command shouldFilter={false}>
            <CommandInput
              value={search}
              onValueChange={setSearch}
              placeholder="按型号名称搜索…"
            />
            <CommandList onScroll={handleListScroll}>
              {listQuery.isLoading && (
                <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
                  <Spinner />
                  正在搜索…
                </div>
              )}

              {!listQuery.isLoading && forbidden && (
                <div className="px-3 py-6 text-center text-xs text-muted-foreground">
                  当前角色无权读取设备型号列表
                </div>
              )}

              {!listQuery.isLoading && listQuery.isError && !forbidden && (
                <div className="flex flex-col items-center gap-2 px-3 py-5 text-center text-xs text-muted-foreground">
                  <span>加载设备型号失败</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => void listQuery.refetch()}
                  >
                    重试
                  </Button>
                </div>
              )}

              {!listQuery.isLoading && !listQuery.isError && !showEmptyOption && items.length === 0 && (
                <CommandEmpty>没有匹配的设备型号</CommandEmpty>
              )}

              {!listQuery.isLoading && !listQuery.isError && (showEmptyOption || items.length > 0) && (
                <CommandGroup>
                  {showEmptyOption && (
                    <CommandItem
                      value="__all__"
                      data-checked={normalizedValue === null ? "true" : undefined}
                      onSelect={handleClear}
                    >
                      <span className="truncate">{emptyOptionLabel}</span>
                    </CommandItem>
                  )}

                  {items.map((model) => (
                    <CommandItem
                      key={model.id}
                      value={model.id}
                      data-checked={model.id === normalizedValue ? "true" : undefined}
                      onSelect={() => handleSelectModel(model)}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <span className="truncate">{model.name}</span>
                        {model.model_name && model.model_name !== model.name && (
                          <span className="truncate text-[11px] text-muted-foreground">
                            {model.model_name}
                          </span>
                        )}
                        {model.status === 2 && (
                          <Badge variant="secondary" className="h-4 shrink-0 px-1 text-[10px]">
                            停用
                          </Badge>
                        )}
                      </div>
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
            </CommandList>

            {!listQuery.isLoading && !listQuery.isError && total > 0 && (
              <div className="flex items-center justify-between border-t border-border/60 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                <span>
                  已加载 {items.length} / {total}
                  {listQuery.isFetching && !listQuery.isFetchingNextPage ? " · 更新中…" : ""}
                </span>
                {listQuery.hasNextPage && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="h-6 px-2 text-[11px]"
                    disabled={listQuery.isFetchingNextPage}
                    onClick={() => void listQuery.fetchNextPage()}
                  >
                    {listQuery.isFetchingNextPage ? (
                      <>
                        <Spinner className="mr-1 size-3" />
                        加载中…
                      </>
                    ) : (
                      "加载更多"
                    )}
                  </Button>
                )}
              </div>
            )}
          </Command>
        </PopoverContent>
      </div>
    </Popover>
  )
}
