import { useState } from "react"
import { Link } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertTriangle,
  ArrowUpRight,
  Ban,
  Building2,
  CheckCircle2,
  MessageSquareText,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Truck,
  X,
} from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { getErrorMessage, isVersionConflict } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import { queryKeys } from "@/lib/query-keys"
import { cn } from "@/lib/utils"
import { CompanyTypeBadges } from "@/pages/vendor-management/components/company-meta"
import { labelDeviceCategory } from "@/components/receiving/receiving-meta"
import { createIdempotencyKey } from "@/services/receiving-metadata"
import { deviceModelsService, type CatalogModelDTO } from "@/services/receiving-models"
import {
  supplyModelsKey,
  supplyModelsService,
  type SupplyRelation,
  type SupplySide,
  type SupplyView,
} from "@/services/supply-models"
import { companiesService, type CompanyDTO } from "@/services/vendor-management"

const PAGE_SIZE = 20
const MAX_BATCH_SELECT = 100
const MAX_NOTE_LENGTH = 1024

type StatusFilter = "" | "1" | "2"

interface CandidateSelection {
  id: string
  name: string
  sub?: string
}

const STATUS_FILTER_OPTIONS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: "", label: "全部" },
  { value: "1", label: "启用中" },
  { value: "2", label: "已停用" },
]

function SupplyNotePopover({
  row,
  disabled,
  onSave,
}: {
  row: SupplyView
  disabled: boolean
  onSave: (note: string) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(row.note ?? "")

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen)
    if (nextOpen) {
      setDraft(row.note ?? "")
    }
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    try {
      await onSave(draft)
      setOpen(false)
    } catch {
      // 错误已由 mutation onError 统一提示
    }
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={disabled}
            className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
          />
        }
      >
        <MessageSquareText className="size-3.5" />
        <span>{row.note ? "编辑备注" : "备注"}</span>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-3">
        <form onSubmit={(event) => void handleSubmit(event)} className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={`supply-note-${row.id}`} className="text-xs font-medium text-foreground">
              供货备注
            </label>
            <span className="font-mono text-[11px] text-muted-foreground">
              {draft.length}/{MAX_NOTE_LENGTH}
            </span>
          </div>
          <Textarea
            id={`supply-note-${row.id}`}
            rows={3}
            maxLength={MAX_NOTE_LENGTH}
            value={draft}
            placeholder="填写采购账期、供货约定或交期说明…"
            className="resize-none text-xs"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !disabled) {
                event.preventDefault()
                void handleSubmit(event)
              }
            }}
          />
          <div className="flex items-center justify-end gap-1.5">
            <Button type="button" size="xs" variant="ghost" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button type="submit" size="xs" disabled={disabled}>
              保存备注
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}

function SupplyAddDialog({
  open,
  onOpenChange,
  side,
  id,
  onChanged,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  side: SupplySide
  id: string
  onChanged: () => Promise<void>
}) {
  const noun = side === "model" ? "供应商" : "设备型号"
  const [candidateSearch, setCandidateSearch] = useState("")
  const [candidatePage, setCandidatePage] = useState(1)
  const [selected, setSelected] = useState<Map<string, CandidateSelection>>(() => new Map())
  const [addKey, setAddKey] = useState(() => createIdempotencyKey("supply-models"))
  const deferredSearch = useDebouncedValue(candidateSearch, 250)

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setCandidateSearch("")
      setCandidatePage(1)
      setSelected(new Map())
      setAddKey(createIdempotencyKey("supply-models"))
    }
    onOpenChange(nextOpen)
  }

  const candidatesQuery = useQuery({
    queryKey: [...supplyModelsKey, "candidates", side, id, candidatePage, deferredSearch],
    enabled: open,
    queryFn: async ({ signal }) => {
      const params = {
        page: candidatePage,
        page_size: PAGE_SIZE,
        search: deferredSearch.trim(),
        status: 1,
      }
      if (side === "model") {
        const res = await companiesService.list({ ...params, type: 2 }, signal)
        return { kind: "company" as const, data: res.data }
      }
      const res = await deviceModelsService.list(params, signal)
      return { kind: "model" as const, data: res.data }
    },
  })

  const candidateItems = candidatesQuery.data?.data.items ?? []
  const candidateTotal = candidatesQuery.data?.data.total ?? 0
  const candidatePageCount = Math.max(1, Math.ceil(candidateTotal / PAGE_SIZE))
  const candidateIDs = candidateItems.map((item) => item.id).join(",")

  const candidateRelationsQuery = useQuery({
    queryKey: [...supplyModelsKey, "candidate-relations", side, id, candidateIDs],
    enabled: open && candidateIDs !== "",
    queryFn: async ({ signal }) => {
      const { data } = await supplyModelsService.list(
        side,
        id,
        {
          page: 1,
          page_size: PAGE_SIZE,
          search: "",
          counterpart_ids: candidateIDs,
        },
        signal,
      )
      return new Map(
        data.items.map((item) => [
          side === "model" ? item.supplier_id : item.device_model_id,
          item,
        ]),
      )
    },
  })

  const addMutation = useMutation({
    mutationFn: () => supplyModelsService.add(side, id, Array.from(selected.keys()), addKey),
    onSuccess: async () => {
      const count = selected.size
      await onChanged()
      notify.success(`已添加 ${count} 个可供货${noun}`)
      handleOpenChange(false)
    },
    onError: (error) => notify.error(getErrorMessage(error, `添加${noun}失败`)),
  })

  const restoreMutation = useMutation({
    mutationFn: (relation: SupplyRelation) =>
      supplyModelsService.update(side, id, relation, { status: 1 }),
    onSuccess: async () => {
      await onChanged()
      notify.success("供货关系已恢复启用")
    },
    onError: async (error) => {
      notify.error(getErrorMessage(error, "恢复供货关系失败"))
      if (isVersionConflict(error)) {
        await onChanged()
      }
    },
  })

  const toggleSelection = (item: CandidateSelection, nextChecked: boolean) => {
    setSelected((prev) => {
      const next = new Map(prev)
      if (nextChecked) {
        if (next.size >= MAX_BATCH_SELECT) return prev
        next.set(item.id, item)
      } else {
        next.delete(item.id)
      }
      return next
    })
    setAddKey(createIdempotencyKey("supply-models"))
  }

  const busy = addMutation.isPending || restoreMutation.isPending
  const waitingRelations = candidateIDs !== "" && candidateRelationsQuery.isPending

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[85svh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="shrink-0 border-b px-5 py-4 pr-12">
          <DialogTitle>添加可供货{noun}</DialogTitle>
          <DialogDescription className="text-xs">
            {side === "model"
              ? `从启用状态的供应商中多选添加（单次最多 ${MAX_BATCH_SELECT} 个）；曾停用的关系可在此直接恢复。`
              : `从启用状态的设备型号中多选添加（单次最多 ${MAX_BATCH_SELECT} 个）；曾停用的关系可在此直接恢复。`}
          </DialogDescription>
        </DialogHeader>

        <div className="shrink-0 space-y-2.5 border-b bg-muted/20 px-5 py-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={`搜索可添加的${noun}`}
              placeholder={
                side === "model" ? "搜索启用的供应商名称或简称…" : "搜索启用的设备名称或型号代码…"
              }
              value={candidateSearch}
              onChange={(event) => {
                setCandidateSearch(event.target.value)
                setCandidatePage(1)
              }}
              className="h-8 bg-background pr-8 pl-8 text-xs"
            />
            {candidateSearch && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => {
                  setCandidateSearch("")
                  setCandidatePage(1)
                }}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          {selected.size > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">
                  待添加{" "}
                  <span className="font-mono font-medium text-foreground">
                    {selected.size}/{MAX_BATCH_SELECT}
                  </span>
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setSelected(new Map())
                    setAddKey(createIdempotencyKey("supply-models"))
                  }}
                  className="text-muted-foreground hover:text-foreground disabled:opacity-50"
                >
                  清空已选
                </button>
              </div>
              <div className="flex max-h-20 flex-wrap gap-1.5 overflow-y-auto">
                {Array.from(selected.values()).map((item) => (
                  <Badge
                    key={item.id}
                    variant="secondary"
                    className="gap-1 pr-1 font-normal"
                  >
                    <span className="max-w-44 truncate">{item.name}</span>
                    <button
                      type="button"
                      aria-label={`移除 ${item.name}`}
                      disabled={busy}
                      onClick={() => toggleSelection(item, false)}
                      className="rounded-sm p-0.5 text-muted-foreground hover:bg-background/60 hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-5 py-3">
          {(candidatesQuery.isPending || waitingRelations) && (
            <div className="flex min-h-48 items-center justify-center gap-2 text-xs text-muted-foreground">
              <Spinner className="size-4" />
              <span>加载可选{noun}…</span>
            </div>
          )}

          {(candidatesQuery.isError || candidateRelationsQuery.isError) && (
            <Alert variant="destructive">
              <AlertDescription className="flex items-center justify-between gap-2 text-xs">
                <span>加载候选{noun}失败，请重试。</span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    if (candidatesQuery.isError) void candidatesQuery.refetch()
                    if (candidateRelationsQuery.isError) void candidateRelationsQuery.refetch()
                  }}
                >
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {candidatesQuery.isSuccess &&
            !waitingRelations &&
            !candidateRelationsQuery.isError && (
              <>
                {candidateItems.length === 0 ? (
                  <div className="flex min-h-48 flex-col items-center justify-center gap-1 rounded-lg border border-dashed text-center text-xs text-muted-foreground">
                    <span>没有符合条件的启用状态{noun}</span>
                    {candidateSearch && (
                      <Button
                        type="button"
                        size="xs"
                        variant="link"
                        onClick={() => {
                          setCandidateSearch("")
                          setCandidatePage(1)
                        }}
                      >
                        清除搜索条件
                      </Button>
                    )}
                  </div>
                ) : (
                  candidateItems.map((rawItem) => {
                    const existing = candidateRelationsQuery.data?.get(rawItem.id)
                    const checked = selected.has(rawItem.id)
                    const selection: CandidateSelection = {
                      id: rawItem.id,
                      name: rawItem.name,
                    }

                    const disabledCheck =
                      existing !== undefined ||
                      busy ||
                      (!checked && selected.size >= MAX_BATCH_SELECT)

                    return (
                      <div
                        key={rawItem.id}
                        className={cn(
                          "flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 transition-colors",
                          checked
                            ? "border-primary/40 bg-primary/5"
                            : existing?.status === 1
                              ? "border-border/60 bg-muted/20"
                              : "border-border/70 hover:bg-muted/30",
                        )}
                      >
                        <div
                          onClick={(event) => {
                            if (disabledCheck) return
                            if (
                              (event.target as HTMLElement).closest(
                                '[role="checkbox"], input[type="checkbox"]',
                              )
                            ) {
                              return
                            }
                            toggleSelection(selection, !checked)
                          }}
                          className={cn(
                            "flex min-w-0 flex-1 items-start gap-2.5",
                            disabledCheck ? "cursor-default" : "cursor-pointer",
                          )}
                        >
                          <Checkbox
                            aria-label={rawItem.name}
                            checked={checked}
                            disabled={disabledCheck}
                            className="mt-0.5"
                            onCheckedChange={(next) =>
                              toggleSelection(selection, Boolean(next))
                            }
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-sm font-medium text-foreground">
                                {rawItem.name}
                              </span>
                              {candidatesQuery.data.kind === "company" ? (
                                <CompanyTypeBadges
                                  type={(rawItem as CompanyDTO).type}
                                  className="[&_[data-slot=badge]]:h-4 [&_[data-slot=badge]]:px-1.5 [&_[data-slot=badge]]:text-[10px]"
                                />
                              ) : (
                                (rawItem as CatalogModelDTO).model_name && (
                                  <Badge
                                    variant="outline"
                                    className="h-4 px-1.5 font-mono text-[10px] font-normal"
                                  >
                                    {(rawItem as CatalogModelDTO).model_name}
                                  </Badge>
                                )
                              )}
                            </div>

                            {candidatesQuery.data.kind === "company" ? (
                              ((rawItem as CompanyDTO).short_name ||
                                (rawItem as CompanyDTO).english_name) && (
                                <p className="truncate text-xs text-muted-foreground">
                                  {[
                                    (rawItem as CompanyDTO).short_name &&
                                      `简称：${(rawItem as CompanyDTO).short_name}`,
                                    (rawItem as CompanyDTO).english_name,
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </p>
                              )
                            ) : (
                              <p className="truncate text-xs text-muted-foreground">
                                {[
                                  labelDeviceCategory((rawItem as CatalogModelDTO).category),
                                  (rawItem as CatalogModelDTO).part_no &&
                                    `料号：${(rawItem as CatalogModelDTO).part_no}`,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="shrink-0">
                          {existing?.status === 1 && (
                            <Badge
                              variant="secondary"
                              className="border border-emerald-500/25 bg-emerald-500/10 text-[11px] font-normal text-emerald-700 dark:text-emerald-300"
                            >
                              已关联
                            </Badge>
                          )}
                          {existing?.status === 2 && (
                            <div className="flex items-center gap-1.5">
                              <Badge
                                variant="outline"
                                className="text-[11px] font-normal text-muted-foreground"
                              >
                                已停用
                              </Badge>
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                disabled={busy}
                                onClick={() => restoreMutation.mutate(existing)}
                                className="h-6 gap-1 px-2 text-xs"
                              >
                                <RotateCcw className="size-3" />
                                恢复启用
                              </Button>
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  })
                )}
              </>
            )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-muted/15 px-5 py-2 text-xs text-muted-foreground">
          <span>
            共 {candidateTotal} 项 · 第 {candidatePage}/{candidatePageCount} 页
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={candidatePage <= 1 || candidatesQuery.isFetching}
              onClick={() => setCandidatePage((p) => p - 1)}
            >
              上一页
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={
                candidatePage * PAGE_SIZE >= candidateTotal || candidatesQuery.isFetching
              }
              onClick={() => setCandidatePage((p) => p + 1)}
            >
              下一页
            </Button>
          </div>
        </div>

        <DialogFooter className="mx-0 mb-0 shrink-0 flex-row items-center justify-between gap-3 border-t bg-muted/30 px-5 py-3 sm:flex-row sm:justify-between">
          <span className="text-xs text-muted-foreground">
            {selected.size > 0 ? `已选 ${selected.size} 项` : `请勾选需要添加的${noun}`}
          </span>

          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => handleOpenChange(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={selected.size === 0 || busy}
              onClick={() => addMutation.mutate()}
            >
              {addMutation.isPending && <Spinner className="mr-1.5 size-3.5" />}
              确认添加（{selected.size}）
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function SupplyModelsPanel({
  side,
  id,
  canWrite,
  canAdd,
}: {
  side: SupplySide
  id: string
  canWrite: boolean
  canAdd: boolean
}) {
  const noun = side === "model" ? "供应商" : "设备型号"
  const client = useQueryClient()
  const [search, setSearch] = useState("")
  const [status, setStatus] = useState<StatusFilter>("")
  const [page, setPage] = useState(1)
  const [addOpen, setAddOpen] = useState(false)
  const deferredSearch = useDebouncedValue(search, 250)

  const query = useQuery({
    queryKey: [...supplyModelsKey, side, id, page, deferredSearch, status],
    queryFn: ({ signal }) =>
      supplyModelsService.list(
        side,
        id,
        {
          page,
          page_size: PAGE_SIZE,
          search: deferredSearch.trim(),
          status: status ? Number(status) : undefined,
        },
        signal,
      ),
  })

  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: supplyModelsKey }),
      client.invalidateQueries({ queryKey: queryKeys.selectableDeviceModels }),
      client.invalidateQueries({ queryKey: ["managed", "references"] }),
    ]).then(() => undefined)

  const updateMutation = useMutation({
    mutationFn: ({
      relation,
      changes,
    }: {
      relation: SupplyRelation
      changes: { note?: string; status?: number }
    }) => supplyModelsService.update(side, id, relation, changes),
    onSuccess: async () => {
      await refresh()
      notify.success("供货关系已更新")
    },
    onError: async (error) => {
      notify.error(getErrorMessage(error, "更新供货关系失败"))
      if (isVersionConflict(error)) {
        await refresh()
      }
    },
  })

  const items = query.data?.data.items ?? []
  const total = query.data?.data.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const hasActiveFilter = search.trim() !== "" || status !== ""

  const resetFilters = () => {
    setSearch("")
    setStatus("")
    setPage(1)
  }

  return (
    <>
      <Card className="gap-0 overflow-hidden pb-0">
        <CardHeader className="space-y-3 border-b pb-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2">
                <CardTitle className="text-sm">可供货{noun}</CardTitle>
                {query.isSuccess && (
                  <Badge variant="secondary" className="font-mono text-[11px]">
                    {total}
                  </Badge>
                )}
              </div>
              <CardDescription className="text-xs">
                {side === "model"
                  ? "维护可向该设备型号供货的供应商渠道；采购订单将校验供货关系与双方启用状态。"
                  : "维护该供应商可供应的设备型号；停用关系不影响已生成的历史单据。"}
              </CardDescription>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <Button
                type="button"
                size="icon-sm"
                variant="outline"
                aria-label="刷新供货关系"
                disabled={query.isFetching}
                onClick={() => void query.refetch()}
              >
                <RefreshCw className={cn("size-3.5", query.isFetching && "animate-spin")} />
              </Button>
              {canAdd && (
                <Button type="button" size="sm" onClick={() => setAddOpen(true)}>
                  <Plus className="mr-1.5 size-4" />
                  添加{noun}
                </Button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative min-w-44 flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label="搜索供货关系"
                placeholder={
                  side === "model" ? "搜索供应商名称或简称…" : "搜索设备名称或型号代码…"
                }
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value)
                  setPage(1)
                }}
                className="h-8 pr-8 pl-8 text-xs"
              />
              {search && (
                <button
                  type="button"
                  aria-label="清空搜索"
                  onClick={() => {
                    setSearch("")
                    setPage(1)
                  }}
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>

            <div
              role="group"
              aria-label="供货关系状态筛选"
              className="inline-flex items-center rounded-lg border bg-muted/40 p-0.5"
            >
              {STATUS_FILTER_OPTIONS.map((option) => {
                const active = status === option.value
                return (
                  <button
                    key={option.value || "all"}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setStatus(option.value)
                      setPage(1)
                    }}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                      active
                        ? "bg-background text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {option.label}
                  </button>
                )
              })}
            </div>
          </div>
        </CardHeader>

        <CardContent className="split-workspace-scroll p-0">
          {query.isPending && (
            <div className="flex min-h-48 items-center justify-center gap-2 text-xs text-muted-foreground">
              <Spinner className="size-4" />
              <span>加载供货关系…</span>
            </div>
          )}

          {query.isError && (
            <div className="p-4">
              <Alert variant="destructive">
                <AlertDescription className="flex items-center justify-between gap-2 text-xs">
                  <span>{getErrorMessage(query.error, "供货关系加载失败")}</span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => void query.refetch()}
                  >
                    重试
                  </Button>
                </AlertDescription>
              </Alert>
            </div>
          )}

          {query.isSuccess && items.length === 0 && (
            <div className="p-6">
              <Empty className="border border-dashed py-10">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    {side === "model" ? <Truck /> : <Server />}
                  </EmptyMedia>
                  <EmptyTitle className="text-sm">
                    {hasActiveFilter ? "未找到符合条件的供货关系" : `暂未关联可供货${noun}`}
                  </EmptyTitle>
                  <EmptyDescription className="text-xs">
                    {hasActiveFilter
                      ? "请尝试调整搜索关键词或切换状态筛选条件。"
                      : side === "model"
                        ? "添加供应商后，采购订单录入该设备型号时可选用对应供货渠道。"
                        : "添加设备型号后，采购订单选择该供应商时可校验并选用对应型号。"}
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  {hasActiveFilter ? (
                    <Button type="button" size="sm" variant="outline" onClick={resetFilters}>
                      重置筛选条件
                    </Button>
                  ) : (
                    canAdd && (
                      <Button type="button" size="sm" onClick={() => setAddOpen(true)}>
                        <Plus className="mr-1.5 size-4" />
                        添加{noun}
                      </Button>
                    )
                  )}
                </EmptyContent>
              </Empty>
            </div>
          )}

          {query.isSuccess && items.length > 0 && (
            <div className="divide-y divide-border/60">
              {items.map((row) => {
                const counterpartEnabled =
                  side === "model"
                    ? row.supplier_status === 1 && row.supplier_type !== 1
                    : row.device_model_status === 1

                const unavailableReason =
                  side === "model"
                    ? row.supplier_type === 1
                      ? "企业已变更为仅制造商"
                      : "供应商已停用"
                    : "设备型号已停用"

                return (
                  <div
                    key={row.id}
                    className="flex flex-col gap-2.5 px-4 py-3 transition-colors hover:bg-muted/25 sm:flex-row sm:items-start sm:justify-between"
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted/40 text-muted-foreground">
                        {side === "model" ? (
                          <Building2 className="size-4" />
                        ) : (
                          <Server className="size-4" />
                        )}
                      </div>

                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          {side === "model" ? (
                            <>
                              <span className="text-sm font-medium text-foreground">
                                {row.supplier_name}
                              </span>
                              <CompanyTypeBadges
                                type={row.supplier_type}
                                className="[&_[data-slot=badge]]:h-5 [&_[data-slot=badge]]:px-1.5 [&_[data-slot=badge]]:text-[11px]"
                              />
                            </>
                          ) : (
                            <>
                              <Link
                                to={`/model-management/device-models/${row.device_model_id}`}
                                className="inline-flex items-center gap-1 text-sm font-medium text-foreground hover:text-primary hover:underline"
                              >
                                <span>{row.device_model_name}</span>
                                <ArrowUpRight className="size-3.5 text-muted-foreground" />
                              </Link>
                              {row.device_model_number && (
                                <Badge
                                  variant="outline"
                                  className="h-5 px-1.5 font-mono text-[11px] font-normal"
                                >
                                  {row.device_model_number}
                                </Badge>
                              )}
                            </>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          {row.status === 1 ? (
                            <Badge
                              variant="secondary"
                              className="h-5 gap-1 border border-emerald-500/25 bg-emerald-500/10 px-1.5 text-[11px] font-normal text-emerald-700 dark:text-emerald-300"
                            >
                              <CheckCircle2 className="size-3" />
                              供货启用
                            </Badge>
                          ) : (
                            <Badge
                              variant="outline"
                              className="h-5 gap-1 px-1.5 text-[11px] font-normal text-muted-foreground"
                            >
                              <Ban className="size-3" />
                              关系已停用
                            </Badge>
                          )}

                          {counterpartEnabled ? (
                            <span className="text-muted-foreground">{noun}可用</span>
                          ) : (
                            <Badge
                              variant="outline"
                              className="h-5 gap-1 border-amber-500/40 bg-amber-500/10 px-1.5 text-[11px] font-normal text-amber-700 dark:text-amber-300"
                            >
                              <AlertTriangle className="size-3" />
                              {unavailableReason}
                            </Badge>
                          )}
                        </div>

                        {row.note && (
                          <p className="rounded-md border border-border/50 bg-muted/30 px-2.5 py-1.5 text-xs break-words text-muted-foreground">
                            {row.note}
                          </p>
                        )}
                      </div>
                    </div>

                    {canWrite && (
                      <div className="flex shrink-0 items-center justify-end gap-1.5 sm:self-center">
                        <SupplyNotePopover
                          row={row}
                          disabled={updateMutation.isPending}
                          onSave={async (note) => {
                            await updateMutation.mutateAsync({
                              relation: row,
                              changes: { note },
                            })
                          }}
                        />
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={
                            updateMutation.isPending || (row.status === 2 && !counterpartEnabled)
                          }
                          title={
                            row.status === 2 && !counterpartEnabled
                              ? `${unavailableReason}，暂不可恢复供货关系`
                              : undefined
                          }
                          onClick={() =>
                            updateMutation.mutate({
                              relation: row,
                              changes: { status: row.status === 1 ? 2 : 1 },
                            })
                          }
                          className="h-7 text-xs"
                        >
                          {row.status === 1 ? "停用" : "恢复启用"}
                        </Button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>

        {query.isSuccess && total > 0 && (
          <CardFooter className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs text-muted-foreground">
            <span>
              共 {total} 条供货关系 · 第 {page}/{pageCount} 页
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={page <= 1 || query.isFetching}
                onClick={() => setPage((p) => p - 1)}
              >
                上一页
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={page * PAGE_SIZE >= total || query.isFetching}
                onClick={() => setPage((p) => p + 1)}
              >
                下一页
              </Button>
            </div>
          </CardFooter>
        )}
      </Card>

      {canAdd && (
        <SupplyAddDialog
          open={addOpen}
          onOpenChange={setAddOpen}
          side={side}
          id={id}
          onChanged={async () => {
            setPage(1)
            await refresh()
          }}
        />
      )}
    </>
  )
}
