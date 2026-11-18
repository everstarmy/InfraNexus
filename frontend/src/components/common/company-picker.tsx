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
import { companiesService, type CompanyDTO } from "@/services/vendor-management"

export type CompanyPickerRole = "manufacturer" | "supplier" | "all"

const ROLE_META: Record<
  CompanyPickerRole,
  {
    type?: number
    placeholder: string
    searchPlaceholder: string
    emptyText: string
  }
> = {
  manufacturer: {
    type: 1,
    placeholder: "请选择制造商",
    searchPlaceholder: "按制造商名称搜索…",
    emptyText: "没有匹配的制造商",
  },
  supplier: {
    type: 2,
    placeholder: "请选择供应商",
    searchPlaceholder: "按供应商名称搜索…",
    emptyText: "没有匹配的供应商",
  },
  all: {
    type: undefined,
    placeholder: "请选择企业",
    searchPlaceholder: "按企业名称搜索…",
    emptyText: "没有匹配的企业",
  },
}

export interface CompanyPickerProps {
  role?: CompanyPickerRole
  value: string | null | undefined
  valueLabel?: string
  onChange: (id: string | null, company?: CompanyDTO) => void
  status?: number
  pageSize?: number
  placeholder?: string
  searchPlaceholder?: string
  emptyOptionLabel?: string
  allowClear?: boolean
  disabled?: boolean
  className?: string
  triggerClassName?: string
  id?: string
  "aria-label"?: string
  "aria-invalid"?: boolean
  "aria-describedby"?: string
}

export function CompanyPicker({
  role = "all",
  value,
  valueLabel,
  onChange,
  status,
  pageSize = 20,
  placeholder,
  searchPlaceholder,
  emptyOptionLabel,
  allowClear = true,
  disabled = false,
  className,
  triggerClassName,
  id,
  "aria-label": ariaLabel,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
}: CompanyPickerProps) {
  const meta = ROLE_META[role]
  const normalizedValue = value && value.trim() ? value : null
  const normalizedPageSize = Math.min(Math.max(pageSize, 1), 100)

  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState("")
  const [selectedCompany, setSelectedCompany] = useState<CompanyDTO | null>(null)

  const keyword = useDebouncedValue(search.trim(), 250)

  const listQuery = useInfiniteQuery({
    queryKey: queryKeys.companyPicker({
      type: meta.type,
      status,
      search: keyword || undefined,
    }),
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      companiesService.list(
        {
          type: meta.type,
          status,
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
    enabled: open && !disabled,
    staleTime: 30 * 1000,
    retry: false,
  })

  const items = useMemo(() => {
    const pages = listQuery.data?.pages ?? []
    const seen = new Set<string>()
    const merged: CompanyDTO[] = []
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
    () => (normalizedValue ? items.find((item) => item.id === normalizedValue) ?? null : null),
    [items, normalizedValue],
  )
  const cachedChoice =
    normalizedValue && selectedCompany?.id === normalizedValue ? selectedCompany : null
  const resolvedLocal = matchedInList ?? cachedChoice

  const detailQuery = useQuery({
    queryKey: queryKeys.company(normalizedValue ?? ""),
    queryFn: ({ signal }) => companiesService.get(normalizedValue!, signal),
    enabled: Boolean(normalizedValue) && !valueLabel && !resolvedLocal,
    staleTime: 60 * 1000,
    retry: false,
  })

  const forbidden = getErrorStatus(listQuery.error) === 403
  const showEmptyOption = Boolean(emptyOptionLabel) && !search.trim()
  const resolvedPlaceholder = placeholder ?? meta.placeholder
  const resolvedSearchPlaceholder = searchPlaceholder ?? meta.searchPlaceholder

  const displayLabel = normalizedValue
    ? valueLabel ||
      resolvedLocal?.name ||
      detailQuery.data?.data.name ||
      (detailQuery.isFetching ? "加载中…" : normalizedValue)
    : (emptyOptionLabel ?? resolvedPlaceholder)

  const handleOpenChange = (nextOpen: boolean) => {
    if (disabled) return
    setOpen(nextOpen)
    if (!nextOpen) {
      setSearch("")
    }
  }

  const handleSelectCompany = (company: CompanyDTO) => {
    setSelectedCompany(company)
    onChange(company.id, company)
    setOpen(false)
    setSearch("")
  }

  const handleClear = () => {
    setSelectedCompany(null)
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
            aria-label="清除选择"
          >
            <X />
          </Button>
        )}

        <PopoverContent align="start" className="w-(--anchor-width) min-w-68 p-0">
          <Command shouldFilter={false}>
            <CommandInput
              value={search}
              onValueChange={setSearch}
              placeholder={resolvedSearchPlaceholder}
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
                  当前角色无权读取企业列表
                </div>
              )}

              {!listQuery.isLoading && listQuery.isError && !forbidden && (
                <div className="flex flex-col items-center gap-2 px-3 py-5 text-center text-xs text-muted-foreground">
                  <span>加载企业列表失败</span>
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
                <CommandEmpty>{meta.emptyText}</CommandEmpty>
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

                  {items.map((company) => {
                    const subLabel =
                      company.short_name && company.short_name !== company.name
                        ? company.short_name
                        : company.english_name && company.english_name !== company.name
                          ? company.english_name
                          : undefined

                    return (
                      <CommandItem
                        key={company.id}
                        value={company.id}
                        data-checked={company.id === normalizedValue ? "true" : undefined}
                        onSelect={() => handleSelectCompany(company)}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <span className="truncate">{company.name}</span>
                          {subLabel && (
                            <span className="truncate text-[11px] text-muted-foreground">
                              {subLabel}
                            </span>
                          )}
                          {company.status === 2 && (
                            <Badge variant="secondary" className="h-4 shrink-0 px-1 text-[10px]">
                              停用
                            </Badge>
                          )}
                        </div>
                      </CommandItem>
                    )
                  })}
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

export function ManufacturerPicker(props: Omit<CompanyPickerProps, "role">) {
  return <CompanyPicker role="manufacturer" {...props} />
}

export function SupplierPicker(props: Omit<CompanyPickerProps, "role">) {
  return <CompanyPicker role="supplier" {...props} />
}
