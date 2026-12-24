import { useEffect, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { ScanBarcode } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { AssetLocationPicker } from "@/components/receiving/asset-location-picker"
import { ReasonPromptDialog } from "@/components/receiving/reason-dialog"
import { useConfirm } from "@/components/common/confirm-dialog"
import { getErrorMessage } from "@/lib/api-error"
import { fetchAllPages } from "@/lib/fetch-all-pages"
import { notify } from "@/lib/notify"
import { queryKeys } from "@/lib/query-keys"
import type { ArrivalLineDTO, ArrivalOrderState } from "@/services/arrival-orders"
import { createIdempotencyKey, type AssetLocationInput } from "@/services/receiving-metadata"
import {
  matchReceivingPhotos,
  discardQuickItem,
  quickItems,
  quickProgress,
  queuedPhotoTargets,
  QUICK_RECEIVING_REFRESH_MS,
  splitQuickSubmission,
  serialRange,
  type PhotoTarget,
  type QueueEntry,
  type QuickItem,
  type QuickItemState,
  selectionOf,
  transferQuickItem,
} from "@/services/quick-receiving"
import { useAuth } from "@/stores/auth-context"
import { CameraReceivingDialog } from "./camera-receiving-dialog"
import { QuickReceivingFailures, QuickReceivingResults } from "./quick-receiving-feedback"
import { QuickReceivingProgressPanel } from "./quick-receiving-progress"
import { useQuickReceivingQueue, type QuickQueueFailure } from "./use-quick-receiving-queue"

type QuickView = "" | Exclude<QuickItemState, "pending"> | "failed"

export function QuickStation({
  order,
  operator,
  orderState,
  orderVersion,
  lines,
  names,
}: {
  order: string
  operator: string
  orderState: ArrivalOrderState
  orderVersion: number
  lines: ArrivalLineDTO[]
  names: Map<string, string>
}) {
  const { can } = useAuth()
  const client = useQueryClient()
  const confirm = useConfirm()
  const [lineId, setLine] = useState("")
  const [location, setLocation] = useState<AssetLocationInput | null>(null)
  const [cameraScope, setCameraScope] = useState<{
    line: string
    lineName: string
    location: AssetLocationInput
  } | null>(null)
  const [sn, setSN] = useState("")
  const [rangeEnd, setRangeEnd] = useState("")
  const [rangeMode, setRangeMode] = useState(false)
  const [excluded, setExcluded] = useState(new Set<string>())
  const [active, setActive] = useState<PhotoTarget | null>(null)
  const [search, setSearch] = useState("")
  const [filterLine, setFilterLine] = useState("")
  const [filterOperator, setFilterOperator] = useState("")
  const [view, setView] = useState<QuickView>("")
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [transfer, setTransfer] = useState<{ item: QuickItem; key: string } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const photoSection = useRef<HTMLDivElement>(null)
  const photoTarget = useRef<PhotoTarget | null>(null)
  const deviceFilters = useRef<HTMLDivElement>(null)
  const {
    db,
    pending,
    submitting,
    failures,
    error,
    recentReceipts,
    enqueue,
    sync,
    getFailedEntry,
    resolveFailure,
  } = useQuickReceivingQueue(order, operator)
  const progress = useQuery({
    queryKey: queryKeys.quickReceivingProgress(order),
    queryFn: ({ signal }) => quickProgress(order, signal),
    refetchInterval: QUICK_RECEIVING_REFRESH_MS,
    staleTime: 0,
  })
  const sharedVersion = progress.data?.order_version ?? 0
  const currentState =
    progress.data && sharedVersion >= orderVersion ? progress.data.state : orderState
  const accepting = currentState === "open"
  const allowReview = accepting || currentState === "completed"
  const canUseCamera = accepting && can("receipts:update") && can("receipts:evidence")
  const operators = progress.data?.operators ?? []
  const operatorNames = new Map(operators.map(({ id, name }) => [id, name]))
  operatorNames.set(operator, "我")

  useEffect(() => {
    if (sharedVersion > orderVersion) {
      void Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.arrivalOrder(order) }),
        client.invalidateQueries({ queryKey: queryKeys.arrivalOrderLines(order) }),
        client.invalidateQueries({
          queryKey: queryKeys.receipts({ purchase_batch_id: order, page: 1, page_size: 20 }),
        }),
      ])
    }
  }, [client, order, orderVersion, sharedVersion])

  const scope = {
    search: search.trim() || undefined,
    line: filterLine || undefined,
    operator: filterOperator || undefined,
  }
  const listState = view && view !== "failed" ? view : undefined
  const list = useQuery({
    queryKey: ["quick-items", order, page, scope, listState],
    queryFn: ({ signal }) => quickItems(order, page, { ...scope, state: listState }, signal),
    enabled: view !== "failed",
    refetchInterval: QUICK_RECEIVING_REFRESH_MS,
  })
  const transferMutation = useMutation({
    mutationFn: async ({ item, key, reason }: { item: QuickItem; key: string; reason: string }) => {
      if (db) {
        const photos = await queuedPhotoTargets(db, item.line_id)
        if (photos.itemIds.has(item.id) || photos.serials.has(item.serial_number.toUpperCase())) {
          throw new Error(
            `请先同步 ${item.serial_number} 的本机照片，或在待处理清单中处理失败的上传`,
          )
        }
      }
      return transferQuickItem(order, item, reason, key)
    },
    onSuccess: async () => {
      setTransfer(null)
      setView("review")
      setPage(1)
      await Promise.all([
        client.invalidateQueries({ queryKey: ["quick-items", order] }),
        client.invalidateQueries({ queryKey: ["quick-camera-item", order] }),
        client.invalidateQueries({ queryKey: queryKeys.quickReceivingProgress(order) }),
        client.invalidateQueries({ queryKey: queryKeys.receiptsAll }),
      ])
      notify.success("已建立普通验收草稿，请打开验收单继续处理")
    },
    onError: (cause) => {
      notify.error(
        getErrorMessage(cause, cause instanceof Error ? cause.message : "转普通验收失败"),
      )
      void client.invalidateQueries({ queryKey: ["quick-items", order] })
    },
  })

  async function register() {
    const serial = sn.trim()
    if (!accepting || !can("receipts:update") || !serial || !location || !lineId || busy) return
    if (!/^[!-~]{1,128}$/.test(serial)) {
      notify.error("请输入有效的设备序列号")
      return
    }
    setBusy(true)
    try {
      const serials = rangeMode ? serialRange(serial, rangeEnd) : [serial]
      const save = async () => {
        if (rangeMode) {
          const entries: QueueEntry[] = []
          for (let i = 0; i < serials.length; i += 100)
            entries.push({
              key: createIdempotencyKey("scan"),
              command: {
                kind: "batch",
                serials: serials.slice(i, i + 100),
                line: lineId,
                location,
              },
            })
          await enqueue(entries)
          setActive(null)
        } else {
          const device = {
            key: createIdempotencyKey("scan"),
            data: { serial_number: serial, line_id: lineId, location },
          }
          await enqueue([{ key: device.key, command: { kind: "scan", device } }])
          setActive(device)
        }
        setSN("")
        setRangeEnd("")
        input.current?.focus()
      }
      if (
        rangeMode &&
        !(await confirm({
          tone: "default",
          title: `登记 ${serials.length} 台设备？`,
          description: `${serials[0]} 至 ${serials[serials.length - 1]}`,
          confirmText: "确认登记",
        }))
      )
        return
      await save()
    } catch (err) {
      notify.error(err instanceof Error ? err.message : "序列号未保存")
    } finally {
      setBusy(false)
    }
  }
  async function submit() {
    if (preparing || submitting) return
    setPreparing(true)
    try {
      const rows = await fetchAllPages((p) => quickItems(order, p, { ...scope, state: "ready" }))
      const batches = splitQuickSubmission(
        rows.filter((item) => !excluded.has(item.id)),
        new Map(
          lines.map((line) => [
            line.id,
            line.expected_components.reduce((total, item) => total + item.quantity, 0),
          ]),
        ),
      )
      const count = batches.reduce((total, batch) => total + batch.length, 0)
      if (!count) {
        notify.info("当前筛选下没有可核验入库的设备")
        return
      }
      if (
        !(await confirm({
          tone: "default",
          title: `确认 ${count} 台设备已按订单配置核验？`,
          description: `提交当前筛选范围内勾选的设备，共 ${batches.length} 批。合格设备先入库，异常设备保留在待处理清单。`,
          confirmText: "确认并分批入库",
        }))
      )
        return
      await enqueue(
        batches.map((items) => ({
          key: createIdempotencyKey("submit"),
          command: { kind: "submit", items, partial: true },
        })),
      )
    } catch (cause) {
      notify.error(getErrorMessage(cause, "无法准备入库批次"))
    } finally {
      setPreparing(false)
    }
  }

  function locateDevice(serial: string, line?: string) {
    setSearch(serial)
    setFilterLine(line ?? "")
    setFilterOperator("")
    setView("")
    setPage(1)
  }

  async function retryFailure(failure: QuickQueueFailure) {
    try {
      const entry = await getFailedEntry(failure)
      if (!entry) return
      if (entry.command.kind !== "submit") {
        await resolveFailure(failure, entry, { key: entry.key, command: entry.command })
        return
      }
      const itemIds =
        entry.feedback?.issues.map((issue) => issue.item_id) ??
        entry.command.items.map((item) => item.id)
      const { data } = await quickItems(order, 1, { itemIds, state: "pending" })
      if (!data.items.length) {
        notify.info("该批设备已入库、转验收或撤回，可移除本机失败记录")
        return
      }
      if (
        !(await confirm({
          tone: "default",
          title: `重新核验这批 ${data.items.length} 台设备？`,
          description: "已按最新的设备版本准备重试。请确认这些设备已完成现场核验。",
          confirmText: "核验后重试",
        }))
      )
        return
      await resolveFailure(failure, entry, {
        key: createIdempotencyKey("submit"),
        command: { kind: "submit", items: data.items.map(selectionOf), partial: true },
      })
    } catch (cause) {
      notify.error(getErrorMessage(cause, "无法重试该操作"))
    }
  }

  function removeFailure(failure: QuickQueueFailure) {
    void confirm({
      title: "移除这条本机失败记录？",
      description:
        failure.kind === "photo"
          ? "此操作会移除本机尚未上传的照片，请确认已留存需要的证据。"
          : "该记录将从本机待处理清单移除。",
      confirmText: "移除记录",
      onConfirm: async () => {
        try {
          const entry = await getFailedEntry(failure)
          if (entry) await resolveFailure(failure, entry)
        } catch (cause) {
          notify.error(getErrorMessage(cause, "移除本机记录失败"))
          throw cause
        }
      },
    })
  }

  const serialQuery = search.trim().toUpperCase()
  const matchesSerial = (serial: string) => serial.toUpperCase().includes(serialQuery)
  const visibleFailures = failures.flatMap((failure) => {
    if (failure.issues.length) {
      const issues = failure.issues.filter(
        (issue) =>
          (!filterLine || !issue.line_id || issue.line_id === filterLine) &&
          matchesSerial(issue.serial_number ?? issue.item_id),
      )
      return issues.length ? [{ ...failure, issues }] : []
    }
    const matchesLine = !filterLine || !failure.lines.length || failure.lines.includes(filterLine)
    return matchesLine && failure.serials.some(matchesSerial) ? [failure] : []
  })
  return (
    <section className="grid min-w-0 grid-cols-12 gap-3 rounded-lg border p-3 sm:gap-4 sm:p-4 max-sm:[&_button]:min-h-11 max-sm:[&_input:not([type=checkbox])]:min-h-11 max-sm:[&_input]:text-base">
      <div className="col-span-12 flex flex-wrap justify-between gap-2">
        <h2 className="font-semibold">快捷收货</h2>
        <span className="text-sm text-muted-foreground">
          本机待同步 {pending} 条 · 本机待处理 {failures.length} 条
        </span>
      </div>
      <div className="col-span-12 md:col-span-6">
        <Select
          items={[
            { value: "__empty__", label: "选择订单明细" },
            ...lines.map((l) => ({
              value: l.id,
              label: `#${l.line_no} ${names.get(l.device_model_revision_id) ?? l.device_model_revision_id}`,
            })),
          ]}
          value={lineId === "" ? "__empty__" : lineId}
          onValueChange={(next) => {
            setLine(!next || next === "__empty__" ? "" : next)
            setActive(null)
          }}
        >
          <SelectTrigger aria-label="收货订单明细" className="w-full">
            <SelectValue placeholder="选择订单明细" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__empty__">选择订单明细</SelectItem>
            {lines.map((l) => (
              <SelectItem key={l.id} value={l.id}>
                #{l.line_no} {names.get(l.device_model_revision_id) ?? l.device_model_revision_id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="col-span-12">
        <AssetLocationPicker value={location} onChange={setLocation} />
      </div>
      {canUseCamera && (
        <div className="col-span-12">
          <Button
            className="w-full sm:w-auto"
            disabled={!db || !lineId || !location}
            onClick={() => {
              const line = lines.find((item) => item.id === lineId)
              if (!line || !location) return
              setCameraScope({
                line: line.id,
                lineName: `#${line.line_no} ${names.get(line.device_model_revision_id) ?? line.device_model_revision_id}`,
                location: { ...location },
              })
            }}
          >
            <ScanBarcode aria-hidden="true" />
            手机连续扫码拍照
          </Button>
        </div>
      )}
      {cameraScope && db && (
        <CameraReceivingDialog
          {...cameraScope}
          order={order}
          orderState={currentState}
          operatorNames={operatorNames}
          db={db}
          enqueue={enqueue}
          pending={pending}
          syncIssue={error || (failures.length ? `有 ${failures.length} 条待处理记录` : undefined)}
          onClose={() => setCameraScope(null)}
        />
      )}
      <form
        className="col-span-12 grid min-w-0 gap-2 sm:flex"
        onSubmit={(e) => {
          e.preventDefault()
          void register()
        }}
      >
        <Button type="button" variant="outline" onClick={() => setRangeMode(!rangeMode)}>
          {rangeMode ? "切换扫码" : "连续号段"}
        </Button>
        <Input
          ref={input}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          aria-label="设备序列号"
          placeholder={rangeMode ? "起始 SN" : "扫描设备 SN，回车登记"}
          value={sn}
          onChange={(e) => setSN(e.target.value)}
        />
        {rangeMode && (
          <Input
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            aria-label="结束 SN"
            placeholder="结束 SN（含）"
            value={rangeEnd}
            onChange={(e) => setRangeEnd(e.target.value)}
          />
        )}
        <Button
          type="submit"
          disabled={
            !accepting ||
            !db ||
            busy ||
            !sn.trim() ||
            !lineId ||
            !location ||
            !can("receipts:update")
          }
        >
          登记
        </Button>
      </form>
      <div
        ref={photoSection}
        className="col-span-12 grid min-w-0 gap-3 sm:flex sm:flex-wrap sm:items-center"
      >
        <strong className="break-all">
          {active ? ("id" in active ? active.serial : active.data.serial_number) : "等待扫码"}
        </strong>
        <label>
          验收照片
          <Input
            type="file"
            accept="image/jpeg,image/png"
            capture="environment"
            multiple
            disabled={!allowReview || !active || !db || !can("receipts:evidence")}
            onClick={() => {
              photoTarget.current = active
            }}
            onChange={async (e) => {
              const device = photoTarget.current
              const files = Array.from(e.target.files ?? [])
              e.target.value = ""
              if (!device || !files.length) return
              if (
                files.some(
                  (f) => f.size > 10485760 || !["image/jpeg", "image/png"].includes(f.type),
                )
              ) {
                notify.error("请选择 10 MiB 以内的 JPEG 或 PNG")
                return
              }
              try {
                await enqueue(
                  files.map((file) => ({
                    key: createIdempotencyKey("photo"),
                    command: { kind: "photo", device, file },
                  })),
                )
                notify.success("照片已保存至本机队列")
                input.current?.focus()
              } catch {
                notify.error("照片未保存，请检查本机存储")
              }
            }}
          />
        </label>
      </div>
      {can("receipts:evidence") && accepting && (
        <label className="col-span-12">
          按文件名批量配图（所选订单明细，文件名为 SN.jpg 或 SN.png）
          <Input
            type="file"
            accept="image/jpeg,image/png"
            multiple
            disabled={!db || !lineId}
            onChange={async (e) => {
              const files = Array.from(e.target.files ?? [])
              e.target.value = ""
              if (!files.length) return
              try {
                const items = await fetchAllPages((p) =>
                  quickItems(order, p, { line: lineId, state: "pending" }),
                )
                const entries = matchReceivingPhotos(files, items, lineId)
                if (
                  await confirm({
                    tone: "default",
                    title: `将 ${files.length} 张验收照片关联到匹配的设备？`,
                    description: "照片将按文件名与 SN 匹配，保存到本机后依次上传。",
                    confirmText: "确认配图",
                  })
                )
                  await enqueue(entries)
              } catch (err) {
                notify.error(err instanceof Error ? err.message : "照片匹配失败")
              }
            }}
          />
        </label>
      )}
      {error && (
        <div className="col-span-12 text-destructive">
          {error}{" "}
          <Button variant="outline" onClick={() => void sync()}>
            重试同步
          </Button>
        </div>
      )}
      <div className="col-span-12">
        <QuickReceivingResults receipts={recentReceipts} />
      </div>
      <div className="col-span-12">
        <QuickReceivingProgressPanel
          query={progress}
          names={names}
          onInspectLine={(line) => {
            setFilterLine(line)
            setFilterOperator("")
            setSearch("")
            setView("")
            setPage(1)
            deviceFilters.current?.scrollIntoView({ block: "nearest" })
          }}
        />
      </div>
      <div
        ref={deviceFilters}
        className="col-span-12 grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-4"
      >
        <Select
          items={[
            { value: "__all__", label: "全部订单明细" },
            ...lines.map((line) => ({
              value: line.id,
              label: `#${line.line_no} ${names.get(line.device_model_revision_id) ?? line.device_model_revision_id}`,
            })),
          ]}
          value={filterLine === "" ? "__all__" : filterLine}
          onValueChange={(next) => {
            setFilterLine(!next || next === "__all__" ? "" : next)
            setPage(1)
          }}
        >
          <SelectTrigger aria-label="筛选订单明细" className="w-full">
            <SelectValue placeholder="全部订单明细" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">全部订单明细</SelectItem>
            {lines.map((line) => (
              <SelectItem key={line.id} value={line.id}>
                #{line.line_no}{" "}
                {names.get(line.device_model_revision_id) ?? line.device_model_revision_id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          items={{
            __all__: "全部登记",
            missing_photo: "缺照片",
            ready: "待核验入库",
            review: "普通验收中",
            accepted: "已入库",
            failed: `本机待处理（${failures.length}）`,
          }}
          value={view === "" ? "__all__" : view}
          onValueChange={(next) => {
            setView((!next || next === "__all__" ? "" : next) as QuickView)
            setPage(1)
          }}
        >
          <SelectTrigger aria-label="筛选收货状态" className="w-full">
            <SelectValue placeholder="全部登记" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">全部登记</SelectItem>
            <SelectItem value="missing_photo">缺照片</SelectItem>
            <SelectItem value="ready">待核验入库</SelectItem>
            <SelectItem value="review">普通验收中</SelectItem>
            <SelectItem value="accepted">已入库</SelectItem>
            <SelectItem value="failed">本机待处理（{failures.length}）</SelectItem>
          </SelectContent>
        </Select>
        {view !== "failed" && (
          <Select
            items={[
              { value: "__all__", label: "全部登记人" },
              { value: operator, label: "我的登记" },
              ...(filterOperator && !operatorNames.has(filterOperator)
                ? [{ value: filterOperator, label: "所选登记人" }]
                : []),
              ...operators
                .filter(({ id }) => id !== operator)
                .map(({ id, name }) => ({ value: id, label: name })),
            ]}
            value={filterOperator === "" ? "__all__" : filterOperator}
            onValueChange={(next) => {
              setFilterOperator(!next || next === "__all__" ? "" : next)
              setPage(1)
            }}
          >
            <SelectTrigger aria-label="筛选登记人" className="w-full">
              <SelectValue placeholder="全部登记人" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">全部登记人</SelectItem>
              <SelectItem value={operator}>我的登记</SelectItem>
              {filterOperator && !operatorNames.has(filterOperator) && (
                <SelectItem value={filterOperator}>所选登记人</SelectItem>
              )}
              {operators
                .filter(({ id }) => id !== operator)
                .map(({ id, name }) => (
                  <SelectItem key={id} value={id}>
                    {name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        )}
        <Input
          aria-label="筛选序列号"
          placeholder="查询已登记 SN"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            setPage(1)
          }}
        />
      </div>
      {view === "failed" ? (
        <div className="col-span-12">
          <QuickReceivingFailures
            failures={visibleFailures}
            accepting={accepting}
            allowReview={allowReview}
            submitting={submitting}
            onRetry={(failure) => void retryFailure(failure)}
            onRemove={removeFailure}
            onLocate={locateDevice}
          />
        </div>
      ) : (
        <>
          <div className="col-span-12 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              {list.isError
                ? "设备列表加载失败"
                : list.isPending
                  ? "加载设备记录…"
                  : `符合筛选的设备 ${list.data?.data.total ?? 0} 台`}
            </p>
            {accepting && can("receipts:complete") && (view === "" || view === "ready") && (
              <Button disabled={!db || submitting || preparing} onClick={() => void submit()}>
                {submitting ? "正在提交入库批次" : preparing ? "正在准备批次" : "核验并分批入库"}
              </Button>
            )}
          </div>
          <ul className="col-span-12 min-w-0 max-h-80 overflow-y-auto sm:max-h-64">
            {list.data?.data.items.map((item) => (
              <li
                className="grid min-w-0 grid-cols-2 items-center gap-2 border-b py-2 sm:flex sm:justify-between"
                key={item.id}
              >
                <label className="col-span-2 min-w-0 flex-1 break-all">
                  <span className="block text-xs text-muted-foreground">
                    #{lines.find((line) => line.id === item.line_id)?.line_no ?? "—"} · 登记人{" "}
                    {operatorNames.get(item.operator_id) ?? "—"}
                  </span>
                  {!item.receipt_id && item.photo_count > 0 && (
                    <input
                      type="checkbox"
                      aria-label={`本次入库 ${item.serial_number}`}
                      checked={!excluded.has(item.id)}
                      onChange={(e) =>
                        setExcluded((prev) => {
                          const next = new Set(prev)
                          if (e.target.checked) next.delete(item.id)
                          else next.add(item.id)
                          return next
                        })
                      }
                    />
                  )}{" "}
                  {item.serial_number}
                </label>
                {allowReview && !item.receipt_id && can("receipts:evidence") && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setActive({ id: item.id, serial: item.serial_number, line_id: item.line_id })
                      photoSection.current?.scrollIntoView({ block: "center" })
                    }}
                  >
                    选择补拍
                  </Button>
                )}
                {allowReview && !item.receipt_id && can("receipts:create") && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setTransfer({ item, key: createIdempotencyKey("review") })}
                  >
                    转普通验收
                  </Button>
                )}
                {!item.receipt_id && can("receipts:update") && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      confirm({
                        title: `撤回 ${item.serial_number} 的登记？`,
                        description: `此操作将移除该设备的 ${item.photo_count} 张暂存照片。`,
                        confirmText: "撤回登记",
                        onConfirm: async () => {
                          try {
                            await discardQuickItem(order, item)
                          } catch (err) {
                            notify.error(getErrorMessage(err, "撤回失败"))
                            throw err
                          }
                          await Promise.all([
                            client.invalidateQueries({ queryKey: ["quick-items", order] }),
                            client.invalidateQueries({ queryKey: ["quick-camera-item", order] }),
                            client.invalidateQueries({
                              queryKey: queryKeys.quickReceivingProgress(order),
                            }),
                          ])
                        },
                      })
                    }
                  >
                    撤回
                  </Button>
                )}
                <span className="order-first col-span-2 text-sm text-muted-foreground sm:order-none">
                  {item.photo_count} 张照片 ·{" "}
                  {item.receipt_id ? (
                    <Link
                      className="text-primary underline underline-offset-4"
                      to={`/receipts/${item.receipt_id}`}
                    >
                      {item.review_item_id ? "打开普通验收" : "已入库"}
                    </Link>
                  ) : item.photo_count ? (
                    accepting ? (
                      "待核验"
                    ) : (
                      "待处理"
                    )
                  ) : (
                    "缺照片"
                  )}
                </span>
              </li>
            ))}
          </ul>
          <div className="col-span-12 flex gap-2">
            <Button variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>
              上一页
            </Button>
            <Button
              variant="outline"
              disabled={page * 100 >= (list.data?.data.total ?? 0)}
              onClick={() => setPage(page + 1)}
            >
              下一页
            </Button>
          </div>
        </>
      )}
      <ReasonPromptDialog
        open={!!transfer}
        onOpenChange={(open) => {
          if (!open && !transferMutation.isPending) setTransfer(null)
        }}
        title="转普通验收"
        description={
          transfer
            ? `将设备 ${transfer.item.serial_number} 的 SN、库位和已同步照片带入普通验收草稿。`
            : undefined
        }
        label="异常原因"
        placeholder="填写型号不符、外观破损等现场情况"
        confirmText="创建验收草稿"
        pending={transferMutation.isPending}
        onConfirm={(reason) => {
          if (transfer) transferMutation.mutate({ ...transfer, reason })
        }}
      />
    </section>
  )
}
