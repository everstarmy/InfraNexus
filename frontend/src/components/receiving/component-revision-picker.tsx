import { useMemo, useState, type UIEvent } from "react"
import { useInfiniteQuery } from "@tanstack/react-query"
import { ChevronsUpDown, X } from "lucide-react"
import {
  COMPONENT_KIND_LABELS,
  labelComponentKind,
  useReceivingMetadata,
} from "@/components/receiving/receiving-meta"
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
import {
  componentModelsService,
  formatRevisionTitle,
  type CatalogModelDTO,
  type CatalogRevisionDTO,
  type PublishedRevisionOption,
} from "@/services/receiving-models"

export interface ComponentRevisionPickerOption {
  revisionId: string
  modelId: string
  name: string
  partNo: string
  kind: string
  revisionNo: number
  label: string
}

export function toComponentRevisionPickerOption(
  model: CatalogModelDTO,
  revision: CatalogRevisionDTO,
): ComponentRevisionPickerOption {
  const partNo = model.part_no ?? ""
  return {
    revisionId: revision.id,
    modelId: model.id,
    name: model.name,
    partNo,
    kind: model.kind ?? "other",
    revisionNo: revision.revision_no,
    label: `${model.name} (${partNo || model.model_name || model.kind || model.category || ""}) · ${formatRevisionTitle(revision)}`,
  }
}

export function publishedOptionToPickerOption(
  option: PublishedRevisionOption,
): ComponentRevisionPickerOption {
  return toComponentRevisionPickerOption(option.model, option.revision)
}

interface ComponentRevisionPickerBaseProps {
  options?: ComponentRevisionPickerOption[]
  disabledRevisionIds?: ReadonlySet<string> | string[]
  disabledBadgeText?: string
  pageSize?: number
  placeholder?: string
  searchPlaceholder?: string
  emptyText?: string
  allowClear?: boolean
  disabled?: boolean
  className?: string
  triggerClassName?: string
  id?: string
  "aria-label"?: string
  "aria-invalid"?: boolean
  "aria-describedby"?: string
}

export type ComponentRevisionPickerProps = ComponentRevisionPickerBaseProps &
  (
    | {
        multiple?: false
        value: string | null | undefined
        valueLabel?: string
        onChange: (revisionId: string | null, option?: ComponentRevisionPickerOption) => void
      }
    | {
        multiple: true
        confirmAddition?: boolean
        value: string[]
        valueLabels?: Record<string, string>
        onChange: (revisionIds: string[], options: ComponentRevisionPickerOption[]) => void
      }
  )

const DEFAULT_KINDS = Object.keys(COMPONENT_KIND_LABELS)

export function ComponentRevisionPicker(props: ComponentRevisionPickerProps) {
  const {
    options,
    disabledRevisionIds,
    disabledBadgeText = "已兼容",
    pageSize = 20,
    placeholder,
    searchPlaceholder = "按组件名称或料号搜索…",
    emptyText = "没有匹配的已发布组件",
    allowClear = true,
    disabled = false,
    className,
    triggerClassName,
    id,
    "aria-label": ariaLabel,
    "aria-invalid": ariaInvalid,
    "aria-describedby": ariaDescribedBy,
  } = props

  const isMultiple = props.multiple === true
  const resolvedPlaceholder =
    placeholder ?? (isMultiple ? "选择已发布的组件版本（可多选）" : "选择已发布的组件版本")

  const [pendingIds, setPendingIds] = useState<string[]>([])
  const confirmAddition = props.multiple && props.confirmAddition
  const selectedIds = useMemo(() => {
    if (confirmAddition) return pendingIds
    if (props.multiple === true) {
      const seen = new Set<string>()
      const out: string[] = []
      for (const raw of props.value) {
        const trimmed = raw.trim()
        if (trimmed && !seen.has(trimmed)) {
          seen.add(trimmed)
          out.push(trimmed)
        }
      }
      return out
    }
    const trimmed = props.value?.trim()
    return trimmed ? [trimmed] : []
  }, [confirmAddition, pendingIds, props.multiple, props.value])

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const normalizedPageSize = Math.min(Math.max(pageSize, 1), 100)
  const isRemoteMode = options === undefined

  const [open, setOpen] = useState(false)
  const [selectedKind, setSelectedKind] = useState("")
  const [search, setSearch] = useState("")
  const [selectedCache, setSelectedCache] = useState<
    Record<string, ComponentRevisionPickerOption>
  >({})

  const keyword = useDebouncedValue(search.trim(), 250)
  const metadataQuery = useReceivingMetadata(open && !disabled && isRemoteMode)

  const listQuery = useInfiniteQuery({
    queryKey: queryKeys.componentModelPicker({
      kind: selectedKind || undefined,
      search: keyword || undefined,
    }),
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      componentModelsService.list(
        {
          selectable: true,
          kind: selectedKind || undefined,
          search: keyword || undefined,
          page: pageParam,
          page_size: normalizedPageSize,
        },
        signal,
      ),
    getNextPageParam: (lastPage) => {
      const { page, page_size, total } = lastPage.data
      return page * page_size < total ? page + 1 : undefined
    },
    enabled: open && !disabled && isRemoteMode,
    staleTime: 30 * 1000,
    retry: false,
  })

  const remoteItems = useMemo(() => {
    const pages = listQuery.data?.pages ?? []
    const seen = new Set<string>()
    const merged: ComponentRevisionPickerOption[] = []
    for (const page of pages) {
      for (const model of page.data.items) {
        const rev = model.latest_published_revision
        if (!rev || seen.has(rev.id)) continue
        seen.add(rev.id)
        merged.push(toComponentRevisionPickerOption(model, rev))
      }
    }
    return merged
  }, [listQuery.data])

  const localItems = useMemo(() => {
    if (!options) return []
    const q = search.trim().toLowerCase()
    return options.filter((opt) => {
      if (selectedKind && opt.kind !== selectedKind) return false
      if (!q) return true
      return `${opt.name} ${opt.partNo} ${opt.label}`.toLowerCase().includes(q)
    })
  }, [options, search, selectedKind])

  const items = isRemoteMode ? remoteItems : localItems
  const total = isRemoteMode ? (listQuery.data?.pages[0]?.data.total ?? 0) : localItems.length

  const kindOptions = useMemo(() => {
    if (isRemoteMode) {
      return metadataQuery.data?.data.component_kinds ?? DEFAULT_KINDS
    }
    const present = new Set((options ?? []).map((opt) => opt.kind))
    const ordered = DEFAULT_KINDS.filter((kind) => present.has(kind))
    for (const kind of present) {
      if (!ordered.includes(kind)) ordered.push(kind)
    }
    return ordered
  }, [isRemoteMode, metadataQuery.data, options])

  const disabledSet = useMemo(() => {
    if (!disabledRevisionIds) return null
    return disabledRevisionIds instanceof Set ? disabledRevisionIds : new Set(disabledRevisionIds)
  }, [disabledRevisionIds])

  const poolMap = useMemo(() => {
    const map = new Map<string, ComponentRevisionPickerOption>()
    for (const opt of options ?? []) map.set(opt.revisionId, opt)
    for (const opt of remoteItems) map.set(opt.revisionId, opt)
    return map
  }, [options, remoteItems])

  const resolveOption = (revId: string): ComponentRevisionPickerOption | undefined =>
    poolMap.get(revId) ?? selectedCache[revId]

  const resolveLabel = (revId: string): string => {
    const opt = resolveOption(revId)
    if (opt) return opt.label
    if (props.multiple === true) {
      return props.valueLabels?.[revId] ?? revId
    }
    return props.valueLabel ?? revId
  }

  const hasSelection = selectedIds.length > 0
  const displayLabel = confirmAddition || !hasSelection
    ? resolvedPlaceholder
    : selectedIds.length === 1
      ? resolveLabel(selectedIds[0])
      : `已选择 ${selectedIds.length} 个组件版本`

  const forbidden = isRemoteMode && getErrorStatus(listQuery.error) === 403
  const isLoading = isRemoteMode && listQuery.isLoading
  const isError = isRemoteMode && listQuery.isError

  const handleOpenChange = (nextOpen: boolean) => {
    if (disabled) return
    setOpen(nextOpen)
    if (!nextOpen) {
      setPendingIds([])
      setSearch("")
      setSelectedKind("")
    }
  }

  const handleSelect = (option: ComponentRevisionPickerOption) => {
    if (disabledSet?.has(option.revisionId)) return

    setSelectedCache((prev) => ({ ...prev, [option.revisionId]: option }))

    if (props.multiple === true) {
      const exists = selectedSet.has(option.revisionId)
      const nextIds = exists
        ? selectedIds.filter((id) => id !== option.revisionId)
        : [...selectedIds, option.revisionId]
      if (confirmAddition) {
        setPendingIds(nextIds)
        return
      }
      const nextOptions = nextIds
        .map((id) => (id === option.revisionId ? option : resolveOption(id)))
        .filter((item): item is ComponentRevisionPickerOption => Boolean(item))
      props.onChange(nextIds, nextOptions)
      return
    }

    props.onChange(option.revisionId, option)
    setOpen(false)
    setSearch("")
    setSelectedKind("")
  }

  const handleClear = () => {
    if (props.multiple === true) {
      props.onChange([], [])
      return
    }
    props.onChange(null)
    setOpen(false)
    setSearch("")
    setSelectedKind("")
  }

  const handleListScroll = (e: UIEvent<HTMLDivElement>) => {
    if (!isRemoteMode || !listQuery.hasNextPage || listQuery.isFetchingNextPage) return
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
              id={id}
              type="button"
              variant="outline"
              disabled={disabled}
              aria-label={ariaLabel}
              aria-invalid={ariaInvalid}
              aria-describedby={ariaDescribedBy}
              className={cn(
                "h-8 w-full justify-between gap-2 px-2.5 font-normal",
                triggerClassName,
              )}
            />
          }
        >
          <span
            className={cn(
              "truncate text-left",
              allowClear && hasSelection && !disabled && "pr-5",
              !hasSelection && "text-muted-foreground",
            )}
          >
            {displayLabel}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
        </PopoverTrigger>
        {allowClear && hasSelection && !disabled && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="absolute top-1 right-7 text-muted-foreground"
            onClick={(e) => {
              e.stopPropagation()
              handleClear()
            }}
            aria-label="清除选择"
          >
            <X />
          </Button>
        )}

        <PopoverContent
          align="start"
          className="w-(--anchor-width) min-w-80 max-w-[calc(100vw-2rem)] p-0 sm:min-w-96"
        >
          <Command shouldFilter={false}>
            <CommandInput
              value={search}
              onValueChange={setSearch}
              placeholder={searchPlaceholder}
            />

            {kindOptions.length > 0 && (
              <div
                className="flex flex-wrap gap-1 border-b border-border/60 px-2 py-1.5"
                role="group"
                aria-label="按组件分类筛选"
              >
                <button
                  type="button"
                  aria-pressed={selectedKind === ""}
                  onClick={() => setSelectedKind("")}
                  className={cn(
                    "rounded-md px-2 py-0.5 text-[11px] transition-colors",
                    selectedKind === ""
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  全部
                </button>
                {kindOptions.map((kind) => {
                  const active = selectedKind === kind
                  return (
                    <button
                      key={kind}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSelectedKind(active ? "" : kind)}
                      className={cn(
                        "rounded-md px-2 py-0.5 text-[11px] transition-colors",
                        active
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground",
                      )}
                    >
                      {labelComponentKind(kind)}
                    </button>
                  )
                })}
              </div>
            )}

            <CommandList onScroll={handleListScroll}>
              {isLoading && (
                <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
                  <Spinner />
                  正在搜索…
                </div>
              )}

              {!isLoading && forbidden && (
                <div className="px-3 py-6 text-center text-xs text-muted-foreground">
                  当前角色无权读取组件列表
                </div>
              )}

              {!isLoading && isError && !forbidden && (
                <div className="flex flex-col items-center gap-2 px-3 py-5 text-center text-xs text-muted-foreground">
                  <span>加载组件列表失败</span>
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

              {!isLoading && !isError && items.length === 0 && (
                <CommandEmpty>{emptyText}</CommandEmpty>
              )}

              {!isLoading && !isError && items.length > 0 && (
                <CommandGroup>
                  {items.map((item) => {
                    const isItemDisabled = Boolean(disabledSet?.has(item.revisionId))
                    const isSelected = selectedSet.has(item.revisionId)
                    return (
                      <CommandItem
                        key={item.revisionId}
                        value={item.revisionId}
                        disabled={isItemDisabled}
                        data-checked={isSelected ? "true" : undefined}
                        onSelect={() => handleSelect(item)}
                      >
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate">{item.name}</span>
                            <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px] font-normal">
                              {labelComponentKind(item.kind)}
                            </Badge>
                            {isItemDisabled && (
                              <Badge variant="secondary" className="h-4 shrink-0 px-1 text-[10px]">
                                {disabledBadgeText}
                              </Badge>
                            )}
                          </div>
                          <span className="truncate font-mono text-[11px] text-muted-foreground">
                            {item.partNo || "—"} · v{item.revisionNo}
                          </span>
                        </div>
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              )}
            </CommandList>

            {(isMultiple || (isRemoteMode && !isLoading && !isError && total > 0)) && (
              <div className="flex items-center justify-between gap-2 border-t border-border/60 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                <div className="flex min-w-0 items-center gap-2">
                  {isRemoteMode && !isLoading && !isError && total > 0 && (
                    <span>
                      已加载 {items.length} / {total}
                      {listQuery.isFetching && !listQuery.isFetchingNextPage ? " · 更新中…" : ""}
                    </span>
                  )}
                  {isMultiple && (
                    <span className="font-medium text-foreground">
                      已选 {selectedIds.length} 项
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  {isRemoteMode && !isLoading && !isError && listQuery.hasNextPage && (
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
                  {confirmAddition && <Button type="button" size="xs" variant="ghost" onClick={() => handleOpenChange(false)}>取消</Button>}
                  {isMultiple && (
                    <Button type="button" size="xs" disabled={confirmAddition && !selectedIds.length} onClick={() => {
                      if (props.multiple && props.confirmAddition) {
                        props.onChange(selectedIds, selectedIds.flatMap(id => resolveOption(id) ?? []))
                      }
                      handleOpenChange(false)
                    }}>
                      {confirmAddition ? `添加所选（${selectedIds.length}）` : "完成"}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </Command>
        </PopoverContent>
      </div>
    </Popover>
  )
}
