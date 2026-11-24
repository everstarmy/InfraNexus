import type { RowSelectionState } from "@tanstack/react-table"
import { useMemo, useState, type ReactNode } from "react"
import { X } from "lucide-react"
import { DataTable, createSelectColumn, type ColumnDef } from "@/components/data-table"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { useIsMobile } from "@/hooks/use-mobile"
import { formatDateTime } from "@/lib/format"
import {
  executionOutcomes,
  mountOutcomes,
  mountRoles,
  type MountFact,
  type MountIssue,
  type MountPlanItem,
  type WorkOrderKind,
} from "@/services/work-orders"
import { mountUnitRange } from "./mount-planning"

const selectColumn = createSelectColumn<MountPlanItem>()

interface MountPlanTableProps {
  kind?: WorkOrderKind
  items: MountPlanItem[]
  issues?: MountIssue[]
  facts?: MountFact[]
  selection?: RowSelectionState
  onSelect?: (value: RowSelectionState) => void
  onRemoveAddress?: (device: string, index: number) => void
  onRecord?: (item: MountPlanItem) => void
  actions?: ReactNode
  busy?: boolean
}

function DeviceLabel({ item }: { item: MountPlanItem }) {
  return (
    <div className="min-w-0 space-y-0.5">
      <div className="break-words font-medium">{item.asset_code}</div>
      <div className="break-all text-xs text-muted-foreground">{item.serial_number}</div>
      <div className="break-words text-xs text-muted-foreground">
        {item.model_name} · {item.height_u}U
      </div>
    </div>
  )
}

function Position({ item, showRack = true }: { item: MountPlanItem; showRack?: boolean }) {
  if (!item.rack_id || !item.start_unit)
    return <span className="text-muted-foreground">未安排</span>
  return (
    <div className="space-y-0.5">
      {showRack && (
        <div className="text-xs text-muted-foreground">{item.rack_path || "机柜不可用"}</div>
      )}
      <div className="font-mono">{mountUnitRange(item.start_unit, item.height_u)}</div>
    </div>
  )
}

function Addresses({
  item,
  onRemove,
}: {
  item: MountPlanItem
  onRemove?: MountPlanTableProps["onRemoveAddress"]
}) {
  return (
    <div className="flex flex-wrap gap-1">
      {item.addresses.length ? (
        item.addresses.map((ip, index) => (
          <div
            key={[ip.subnet_id, ip.address, index].join(":")}
            className="inline-flex min-w-0 items-center gap-1 rounded-md border px-2 py-0.5 text-xs"
          >
            <span className="break-words" title={ip.subnet_name}>
              {mountRoles[ip.role]} <span className="font-mono">{ip.address}</span>
              {ip.port ? " · " + ip.port : ""}
            </span>
            {onRemove && (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={"移除 " + ip.address}
                onClick={() => onRemove(item.device_id, index)}
              >
                <X />
              </Button>
            )}
          </div>
        ))
      ) : (
        <span className="text-muted-foreground">—</span>
      )}
    </div>
  )
}

function Outcome({ fact }: { fact?: MountFact }) {
  if (!fact) return <span className="text-muted-foreground">待记录</span>
  return (
    <div className="space-y-1">
      <Badge variant={fact.outcome === "failed" ? "destructive" : "secondary"}>
        {mountOutcomes[fact.outcome]}
      </Badge>
      <div className="text-xs text-muted-foreground">{formatDateTime(fact.effective_at)}</div>
      <div className="whitespace-pre-wrap break-words text-xs">{fact.evidence}</div>
    </div>
  )
}

function Parts({ item }: { item: MountPlanItem }) {
  if (!item.parts?.length) return <span className="text-muted-foreground">未安排</span>
  return (
    <ul className="space-y-1 break-words text-xs">
      {item.parts.map((part) => (
        <li key={part.part_id}>
          {part.operation === "install" ? "安装" : "拆除"} · {part.label || part.part_id}
          {part.slot_key && " · " + part.slot_key}
        </li>
      ))}
    </ul>
  )
}

function Issues({ messages }: { messages: string[] }) {
  return (
    <ul className="space-y-1 break-words text-xs text-destructive">
      {messages.map((message, index) => (
        <li key={index}>{message}</li>
      ))}
    </ul>
  )
}

export function MountPlanTable({
  kind = "mount",
  items,
  issues,
  facts,
  selection,
  onSelect,
  onRemoveAddress,
  onRecord,
  actions,
  busy,
}: MountPlanTableProps) {
  const mobile = useIsMobile()
  const mounting = kind === "mount"
  const [search, setSearch] = useState("")
  const [rackFilter, setRackFilter] = useState("")
  const [outcome, setOutcome] = useState("")
  const [issuesOnly, setIssuesOnly] = useState(false)
  const byFact = useMemo(() => new Map(facts?.map((fact) => [fact.device_id, fact])), [facts])
  const byIssue = useMemo(() => {
    const grouped = new Map<string, string[]>()
    for (const issue of issues ?? []) {
      const list = grouped.get(issue.device_id)
      if (list) list.push(issue.message)
      else grouped.set(issue.device_id, [issue.message])
    }
    return grouped
  }, [issues])
  const rackOptions = useMemo(
    () =>
      new Map(
        items.map((item) => [
          item.rack_id ?? "unassigned",
          item.rack_path || (item.rack_id ? "机柜不可用" : "未安排机柜"),
        ]),
      ),
    [items],
  )
  const activeRack = rackOptions.has(rackFilter) ? rackFilter : ""
  const showFacts = facts !== undefined
  const showIssues = byIssue.size > 0
  const onlyIssues = issuesOnly && showIssues
  const term = search.trim().toLowerCase()
  const filtered = Boolean(term || activeRack || (showFacts && outcome) || onlyIssues)
  const matching = useMemo(() => {
    if (!filtered) return items
    return items.filter(
      (item) =>
        (!term ||
          [item.asset_code, item.serial_number, item.model_name, item.rack_path].some((value) =>
            value.toLowerCase().includes(term),
          )) &&
        (!activeRack || (item.rack_id ?? "unassigned") === activeRack) &&
        (!showFacts ||
          !outcome ||
          (byFact.get(item.device_id)?.outcome ?? "pending") === outcome) &&
        (!onlyIssues || byIssue.has(item.device_id)),
    )
  }, [activeRack, byFact, byIssue, filtered, items, onlyIssues, outcome, showFacts, term])

  const columns = useMemo<ColumnDef<MountPlanItem>[]>(() => {
    const columns: ColumnDef<MountPlanItem>[] = [
      { id: "device", header: "设备 / SN", cell: ({ row }) => <DeviceLabel item={row.original} /> },
      {
        accessorKey: "source_location",
        header: mounting ? "入库位置" : "原位置",
        cell: ({ row }) => row.original.source_location || "—",
      },
    ]
    if (mounting)
      columns.push({
        accessorKey: "rack_path",
        header: "目标机柜 / U 位",
        cell: ({ row }) => <Position item={row.original} />,
      })
    if (mounting || kind === "management_ip")
      columns.push({
        id: "addresses",
        header: mounting ? "计划 IP" : "新管理 IP",
        cell: ({ row }) => <Addresses item={row.original} onRemove={onRemoveAddress} />,
      })
    if (kind === "configuration")
      columns.push({
        id: "parts",
        header: "组件变更",
        cell: ({ row }) => <Parts item={row.original} />,
      })
    if (showFacts)
      columns.push({
        id: "outcome",
        header: "现场结果",
        cell: ({ row }) => <Outcome fact={byFact.get(row.original.device_id)} />,
      })
    if (showIssues)
      columns.push({
        id: "issues",
        header: "待处理",
        cell: ({ row }) => {
          const messages = byIssue.get(row.original.device_id)
          return messages ? <Issues messages={messages} /> : "—"
        },
      })
    if (onRecord)
      columns.push({
        id: "actions",
        header: "操作",
        cell: ({ row }) => (
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={"登记 " + row.original.asset_code + " 的现场结果"}
            disabled={
              busy ||
              (kind === "offboard" && byFact.get(row.original.device_id)?.outcome === "stored")
            }
            onClick={() => onRecord(row.original)}
          >
            登记
          </Button>
        ),
      })
    if (onSelect) columns.unshift(selectColumn)
    return columns
  }, [
    busy,
    byFact,
    byIssue,
    kind,
    mounting,
    onRecord,
    onRemoveAddress,
    onSelect,
    showFacts,
    showIssues,
  ])

  const selectedCount = items.filter((item) => selection?.[item.device_id]).length
  const visibleSelected = matching.filter((item) => selection?.[item.device_id]).length
  const hiddenSelected = selectedCount - visibleSelected
  const heading = (
    <span className="font-medium">
      设备清单 · {filtered ? "显示 " + matching.length + "/" + items.length : items.length} 台
    </span>
  )
  const emptyTitle = filtered ? "没有符合筛选条件的设备" : "暂无设备"
  const searchControl = (
    <Input
      type="search"
      aria-label="搜索设备清单"
      placeholder="搜索资产编号、SN、型号或机柜"
      className="w-full md:w-60"
      value={search}
      onChange={(event) => setSearch(event.target.value)}
    />
  )
  const filters = (
    <>
      {rackOptions.size > 0 && (
        <NativeSelect
          aria-label="按目标机柜筛选"
          className="max-w-full md:max-w-64"
          value={activeRack}
          onChange={(event) => setRackFilter(event.target.value)}
        >
          <NativeSelectOption value="">全部目标机柜</NativeSelectOption>
          {[...rackOptions].map(([id, path]) => (
            <NativeSelectOption key={id} value={id}>
              {path}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      )}
      {showFacts && (
        <NativeSelect
          aria-label="按现场结果筛选"
          value={outcome}
          onChange={(event) => setOutcome(event.target.value)}
        >
          <NativeSelectOption value="">全部现场结果</NativeSelectOption>
          <NativeSelectOption value="pending">待记录</NativeSelectOption>
          {executionOutcomes(kind).map((value) => (
            <NativeSelectOption key={value} value={value}>
              {mountOutcomes[value]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      )}
      {showIssues && (
        <Button
          variant="outline"
          size="sm"
          aria-pressed={onlyIssues}
          onClick={() => setIssuesOnly(!onlyIssues)}
        >
          只看待处理
        </Button>
      )}
      {filtered && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setSearch("")
            setRackFilter("")
            setOutcome("")
            setIssuesOnly(false)
          }}
        >
          清除筛选
        </Button>
      )}
    </>
  )
  const selectionTools = selection && onSelect && matching.length + selectedCount > 0 && (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-muted-foreground" role="status">
        已选 {selectedCount} 台
        {hiddenSelected > 0 && "，其中 " + hiddenSelected + " 台超出当前筛选范围"}
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={
          busy || !matching.length || (visibleSelected === matching.length && hiddenSelected === 0)
        }
        onClick={() =>
          onSelect(Object.fromEntries(matching.map(({ device_id }) => [device_id, true])))
        }
      >
        {hiddenSelected ? "仅选当前结果" : "全选当前结果"}
      </Button>
      {selectedCount > 0 && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onSelect({})}>
          清空选择
        </Button>
      )}
    </div>
  )

  if (mobile) {
    const groups = new Map<string, MountPlanItem[]>()
    for (const item of matching) {
      const rackId = item.rack_id ?? "unassigned"
      const group = groups.get(rackId)
      if (group) group.push(item)
      else groups.set(rackId, [item])
    }
    return (
      <section className="space-y-3" aria-label="设备清单">
        <div className="space-y-2">
          {heading}
          {searchControl}
          <div className="flex flex-wrap gap-2">{filters}</div>
          {selectionTools}
          {actions}
        </div>
        {!matching.length && (
          <p className="rounded-lg border p-4 text-sm text-muted-foreground">{emptyTitle}</p>
        )}
        {[...groups].map(([rackId, group]) => (
          <section key={rackId} className="space-y-2">
            <h3 className="break-words text-sm font-medium">
              {rackOptions.get(rackId)} · {group.length} 台
            </h3>
            <ul className="divide-y rounded-lg border bg-card">
              {group
                .sort((left, right) => left.start_unit - right.start_unit)
                .map((item) => {
                  const messages = byIssue.get(item.device_id)
                  return (
                    <li key={item.device_id} className="space-y-2 px-3 py-3 text-sm">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-start gap-3">
                          {onSelect && selection && (
                            <Checkbox
                              className="mt-0.5"
                              checked={!!selection[item.device_id]}
                              aria-label={"选择 " + item.asset_code}
                              disabled={busy}
                              onCheckedChange={(checked) => {
                                const next = { ...selection }
                                if (checked) next[item.device_id] = true
                                else delete next[item.device_id]
                                onSelect(next)
                              }}
                            />
                          )}
                          <DeviceLabel item={item} />
                        </div>
                        {mounting && (
                          <div className="shrink-0 text-xs">
                            <Position item={item} showRack={false} />
                          </div>
                        )}
                      </div>
                      {item.source_location && (
                        <div className="break-words text-xs text-muted-foreground">
                          {mounting ? "入库于" : "原位置"} {item.source_location}
                        </div>
                      )}
                      {item.addresses.length > 0 && (
                        <Addresses item={item} onRemove={onRemoveAddress} />
                      )}
                      {kind === "configuration" && <Parts item={item} />}
                      {messages && <Issues messages={messages} />}
                      {showFacts && (
                        <div className="flex items-start justify-between gap-3 rounded-md bg-muted/40 px-2 py-2">
                          <div className="min-w-0 text-xs">
                            <Outcome fact={byFact.get(item.device_id)} />
                          </div>
                          {onRecord && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              aria-label={"登记 " + item.asset_code + " 的现场结果"}
                              disabled={
                                busy ||
                                (kind === "offboard" &&
                                  byFact.get(item.device_id)?.outcome === "stored")
                              }
                              onClick={() => onRecord(item)}
                            >
                              登记
                            </Button>
                          )}
                        </div>
                      )}
                    </li>
                  )
                })}
            </ul>
          </section>
        ))}
      </section>
    )
  }

  return (
    <DataTable
      columns={columns}
      data={matching}
      getRowId={(item) => item.device_id}
      toolbarTitle={
        <div className="flex flex-wrap items-center gap-2">
          {heading}
          {selectionTools}
        </div>
      }
      hideSearch
      searchLeading={searchControl}
      searchTrailing={filters}
      actions={actions}
      defaultPageSize={50}
      pageSizeOptions={[20, 50, 100]}
      viewport={{ mode: "max-height", maxHeight: "min(57svh, 38rem)", stickyHeader: true }}
      emptyTitle={emptyTitle}
      hideRefresh
      selectionDisabled={busy}
      controlledSelection={
        selection && onSelect ? { value: selection, onChange: onSelect } : undefined
      }
    />
  )
}
