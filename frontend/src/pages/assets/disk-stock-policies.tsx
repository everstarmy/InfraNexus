import { useRef, useState } from "react"
import { Link } from "react-router-dom"
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AssetLocationPicker } from "@/components/receiving/asset-location-picker"
import { DataTable, type ColumnDef } from "@/components/data-table"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { getErrorMessage } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { componentModelsService } from "@/services/receiving-models"
import type { AssetLocationInput } from "@/services/receiving-metadata"
import { diskStockPolicies, type StockBalance } from "@/services/disk-stock-policies"
import { useAuth } from "@/stores/auth-context"

function useBalance(page: number, size: number, low: boolean) {
  return useQuery({
    queryKey: ["disk-stock-policies", page, size, low],
    queryFn: ({ signal }) => diskStockPolicies.list(page, size, low, signal),
    refetchInterval: 60_000,
  })
}
export function DiskShortageReminder() {
  const query = useBalance(1, 3, true)
  if (query.isError)
    return (
      <p role="alert">
        硬盘安全库存加载失败{" "}
        <Button variant="link" onClick={() => query.refetch()}>
          重试
        </Button>
      </p>
    )
  const data = query.data?.data
  if (!data?.total) return null
  return (
    <section className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/30 bg-warning-soft/50 px-3.5 py-2.5">
      <div className="min-w-0 flex-1 space-y-0.5">
        <h2 className="text-[13px] font-medium text-foreground">{data.total} 项硬盘库存低于阈值</h2>
        {data.items.map((r) => (
          <p key={r.id} className="truncate text-xs text-muted-foreground tabular-nums">
            {r.part_no} · {r.location_name} · 可用 {r.available} / 最低 {r.minimum} · 缺 {r.shortage}{" "}
            块 · 待补 {r.outstanding} 块
          </p>
        ))}
      </div>
      <Button
        nativeButton={false}
        size="sm"
        variant="outline"
        render={<Link to="/assets/components?stockPolicies=low" />}
      >
        查看库存缺口
      </Button>
    </section>
  )
}

function PolicyEditor({ row, onClose }: { row: StockBalance | null; onClose: () => void }) {
  const [search, setSearch] = useState("")
  const term = useDebouncedValue(search.trim(), 250)
  const [model, setModel] = useState("")
  const [location, setLocation] = useState<AssetLocationInput | null>(null)
  const [qty, setQty] = useState(row ? String(row.minimum) : "")
  const lastCommand = useRef({ payload: "", key: "" })
  function saveThreshold() {
    const payload = JSON.stringify([
      row?.id,
      row?.version,
      model,
      location?.warehouse_id,
      location?.bin_id,
      Number(qty),
    ])
    if (lastCommand.current.payload !== payload)
      lastCommand.current = { payload, key: crypto.randomUUID() }
    mutation.mutate({ key: lastCommand.current.key })
  }
  const client = useQueryClient()
  const models = useInfiniteQuery({
    queryKey: ["disk-policy-models", term],
    initialPageParam: 1,
    enabled: !row,
    queryFn: ({ pageParam, signal }) =>
      componentModelsService.list(
        { kind: "disk", status: 1, search: term, page: pageParam, page_size: 50 },
        signal,
      ),
    getNextPageParam: ({ data }) =>
      data.page * data.page_size < data.total ? data.page + 1 : undefined,
  })
  const mutation = useMutation({
    mutationFn: ({ key }: { key: string }) =>
      row
        ? diskStockPolicies.update(row, Number(qty), key)
        : diskStockPolicies.create(model, location!, Number(qty), key),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["disk-stock-policies"] })
      notify.success("安全库存阈值已保存")
      onClose()
    },
    onError: () => client.invalidateQueries({ queryKey: ["disk-stock-policies"] }),
  })
  const valid = /^\d+$/.test(qty) && Number(qty) <= 1000000 && (row || (model && location?.bin_id))
  return (
    <fieldset disabled={mutation.isPending} className="space-y-3 rounded-md border p-3">
      <legend>{row ? `调整 ${row.part_no} · ${row.location_name}` : "设置硬盘安全库存"}</legend>
      {!row && (
        <>
          <Input
            aria-label="搜索硬盘料号"
            placeholder="搜索硬盘名称或料号"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setModel("")
            }}
          />
          <Select
            items={[
              { value: "__empty__", label: "选择硬盘料号" },
              ...(models.data?.pages.flatMap((p) => p.data.items) ?? []).map((m) => ({
                value: m.id,
                label: `${m.part_no} · ${m.name}`,
              })),
            ]}
            value={model === "" ? "__empty__" : model}
            onValueChange={(value) => setModel(!value || value === "__empty__" ? "" : value)}
          >
            <SelectTrigger aria-label="硬盘料号" className="w-full">
              <SelectValue placeholder="选择硬盘料号" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__empty__">选择硬盘料号</SelectItem>
              {models.data?.pages
                .flatMap((p) => p.data.items)
                .map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.part_no} · {m.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          {models.isError && (
            <p role="alert">
              {getErrorMessage(models.error)}{" "}
              <Button variant="link" onClick={() => models.refetch()}>
                重试
              </Button>
            </p>
          )}
          {models.hasNextPage && (
            <Button
              variant="outline"
              disabled={models.isFetchingNextPage}
              onClick={() => models.fetchNextPage()}
            >
              更多料号
            </Button>
          )}
          <AssetLocationPicker value={location} onChange={setLocation} />
        </>
      )}
      <label>
        最低可用数量（块）
        <Input
          type="number"
          min={0}
          max={1000000}
          value={qty}
          onChange={(e) => setQty(e.target.value)}
        />
      </label>
      <p className="text-sm text-muted-foreground">按具体库位计算，设为 0 可停用提醒。</p>
      {mutation.isError && <p role="alert">{getErrorMessage(mutation.error)}</p>}
      <div className="flex gap-2">
        <Button disabled={!valid} onClick={saveThreshold}>
          保存阈值
        </Button>
        <Button variant="outline" onClick={onClose}>
          取消
        </Button>
      </div>
    </fieldset>
  )
}

const columns: ColumnDef<StockBalance>[] = [
  { accessorKey: "part_no", header: "料号" },
  { accessorKey: "location_name", header: "库位" },
  { accessorKey: "minimum", header: "最低数量" },
  { accessorKey: "available", header: "可用" },
  { accessorKey: "shortage", header: "缺口" },
  { accessorKey: "outstanding", header: "厂商待补" },
]
export function DiskStockPolicies({ initialLow }: { initialLow: boolean }) {
  const { can } = useAuth()
  const manage = can("assets:components:stock-policy")
  const [editor, setEditor] = useState<StockBalance | null | undefined>()
  const [low, setLow] = useState(initialLow)
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })
  const query = useBalance(pagination.pageIndex + 1, pagination.pageSize, low)
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          aria-pressed={low}
          onClick={() => {
            setLow(!low)
            setPagination({ ...pagination, pageIndex: 0 })
          }}
        >
          {low ? "显示全部策略" : "只看库存不足"}
        </Button>
        {manage && <Button onClick={() => setEditor(null)}>新增阈值</Button>}
      </div>
      {manage && editor !== undefined && (
        <PolicyEditor key={editor?.id ?? "new"} row={editor} onClose={() => setEditor(undefined)} />
      )}
      <DataTable
        columns={
          manage
            ? [
                ...columns,
                {
                  id: "edit",
                  header: "操作",
                  cell: ({ row }) => (
                    <Button variant="link" onClick={() => setEditor(row.original)}>
                      调整
                    </Button>
                  ),
                },
              ]
            : columns
        }
        data={query.data?.data.items ?? []}
        hideSearch
        loading={query.isLoading}
        error={query.error}
        onRetry={() => query.refetch()}
        serverPagination={{
          ...pagination,
          total: query.data?.data.total ?? 0,
          onChange: setPagination,
        }}
      />
    </div>
  )
}
