import { useCallback, useEffect, useRef, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { NativeSelect } from "@/components/ui/native-select"
import { AssetLocationPicker } from "@/components/receiving/asset-location-picker"
import { useConfirm } from "@/components/common/confirm-dialog"
import { getErrorMessage, getErrorStatus } from "@/lib/api-error"
import { fetchAllPages } from "@/lib/fetch-all-pages"
import { notify } from "@/lib/notify"
import { queryKeys } from "@/lib/query-keys"
import type { ArrivalLineDTO } from "@/services/arrival-orders"
import { createIdempotencyKey, type AssetLocationInput } from "@/services/receiving-metadata"
import {
  matchReceivingPhotos,
  discardQuickItem,
  openStation,
  queueOperation,
  quickItems,
  sendQuickEntry,
  splitQuickSubmission,
  serialRange,
  type PhotoTarget,
  type QueueEntry,
} from "@/services/quick-receiving"
import { useAuth } from "@/stores/auth-context"

export function QuickStation({
  order,
  operator,
  accepting,
  lines,
  names,
}: {
  order: string
  operator: string
  accepting: boolean
  lines: ArrivalLineDTO[]
  names: Map<string, string>
}) {
  const { can } = useAuth()
  const client = useQueryClient()
  const confirm = useConfirm()
  const [lineId, setLine] = useState("")
  const [location, setLocation] = useState<AssetLocationInput | null>(null)
  const [sn, setSN] = useState("")
  const [rangeEnd, setRangeEnd] = useState("")
  const [rangeMode, setRangeMode] = useState(false)
  const [excluded, setExcluded] = useState(new Set<string>())
  const [failed, setFailed] = useState<{ key: IDBValidKey; message: string }[]>([])
  const [active, setActive] = useState<PhotoTarget | null>(null)
  const [db, setDB] = useState<IDBDatabase | null>(null)
  const [pending, setPending] = useState(0)
  const [error, setError] = useState("")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const running = useRef(false)
  const mounted = useRef(true)
  const photoSection = useRef<HTMLDivElement>(null)
  const photoTarget = useRef<PhotoTarget | null>(null)
  const list = useQuery({
    queryKey: ["quick-items", order, page, search],
    queryFn: ({ signal }) => quickItems(order, page, search, false, signal),
    refetchInterval: 5000,
  })
  useEffect(() => {
    mounted.current = true
    let closed = false
    let opened: IDBDatabase | undefined
    openStation(operator, order)
      .then((value) => {
        opened = value
        if (closed) value.close()
        else setDB(value)
      })
      .catch(() => setError("本机无法保存收货记录，请检查浏览器存储"))
    return () => {
      closed = true
      mounted.current = false
      opened?.close()
    }
  }, [operator, order])
  const sync = useCallback(async () => {
    if (!db || running.current) return
    running.current = true
    let changed = false
    let submitted = false
    const failures: { key: IDBValidKey; message: string }[] = []
    let transient = ""
    try {
      const keys = await queueOperation(db, "readonly", (store) => store.getAllKeys())
      setPending(keys.length)
      for (const key of keys) {
        if (!mounted.current || !navigator.onLine) break
        const entry: QueueEntry | undefined = await queueOperation(db, "readonly", (store) =>
          store.get(key),
        )
        if (!entry) continue
        if (entry.failure) {
          failures.push({ key, message: entry.failure })
          continue
        }
        try {
          await sendQuickEntry(order, entry)
          await queueOperation(db, "readwrite", (store) => store.delete(key))
          changed = true
          if (entry.command.kind === "submit") submitted = true
          if (mounted.current) setPending((n) => Math.max(0, n - 1))
        } catch (err) {
          const target =
            entry.command.kind === "submit"
              ? "批量入库"
              : entry.command.kind === "batch"
                ? entry.command.serials[0] + " 至 " + entry.command.serials.at(-1)
                : "id" in entry.command.device
                  ? entry.command.device.serial
                  : entry.command.device.data.serial_number
          const message = target + "：" + getErrorMessage(err, "同步失败")
          const status = getErrorStatus(err)
          if (!status || status >= 500 || [401, 408, 429].includes(status)) {
            transient = message
            break
          }
          await queueOperation(db, "readwrite", (store) =>
            store.put({ ...entry, failure: message }, key),
          )
          failures.push({ key, message })
        }
      }
      if (mounted.current) {
        setPending(await queueOperation(db, "readonly", (store) => store.count()))
        setFailed(failures)
        setError(transient)
      }
    } catch {
      if (mounted.current) setError("本地队列读取失败")
    } finally {
      running.current = false
    }
    if (changed && mounted.current) {
      await client.invalidateQueries({ queryKey: ["quick-items", order] })
      if (submitted)
        await Promise.all(
          [
            queryKeys.arrivalOrdersAll,
            queryKeys.receiptsAll,
            queryKeys.assetDevicesAll,
            queryKeys.assetComponentsAll,
          ].map((queryKey) => client.invalidateQueries({ queryKey })),
        )
    }
  }, [client, db, order])
  useEffect(() => {
    void sync()
    const timer = setInterval(() => void sync(), 4000)
    window.addEventListener("online", sync)
    return () => {
      clearInterval(timer)
      window.removeEventListener("online", sync)
    }
  }, [sync])
  async function enqueue(entries: QueueEntry[]) {
    if (!db) throw new Error("本机存储未就绪")
    await queueOperation(db, "readwrite", (store) => {
      const requests = entries.map((entry) => store.add(entry))
      return requests[requests.length - 1]
    })
    setPending((n) => n + entries.length)
    void sync()
  }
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
    try {
      const rows = await fetchAllPages((p) => quickItems(order, p, "", true))
      const batches = splitQuickSubmission(
        rows.filter((item) => !excluded.has(item.id)),
        new Map(
          lines.map((l) => [l.id, l.expected_components.reduce((n, c) => n + c.quantity, 0)]),
        ),
      )
      const count = batches.reduce((n, b) => n + b.length, 0)
      if (!count) {
        notify.info("当前没有已上传照片的待验设备")
        return
      }
      if (
        !(await confirm({
          tone: "default",
          title: `确认 ${count} 台设备符合订单配置并入库？`,
          description: `范围为整张订单，包含其他页面和搜索范围外已勾选的设备，共生成 ${batches.length} 张验收单。缺少照片的设备继续保留。`,
          confirmText: "确认配置并入库",
        }))
      )
        return
      await enqueue(
        batches.map((items) => ({
          key: createIdempotencyKey("submit"),
          command: { kind: "submit", items },
        })),
      )
    } catch (err) {
      notify.error(getErrorMessage(err, "无法准备入库批次"))
    }
  }
  return (
    <section className="grid min-w-0 grid-cols-12 gap-3 rounded-lg border p-3 sm:gap-4 sm:p-4 max-sm:[&_button]:min-h-11 max-sm:[&_select]:min-h-11 max-sm:[&_input:not([type=checkbox])]:min-h-11 max-sm:[&_input]:text-base max-sm:[&_select]:text-base">
      <div className="col-span-12 flex flex-wrap justify-between gap-2">
        <h2 className="font-semibold">快捷收货</h2>
        <span>
          本机待同步 {pending} 条 · 已登记 {list.data?.data.total ?? 0} 台
        </span>
      </div>
      <div className="col-span-12 md:col-span-6">
        <NativeSelect
          className="w-full"
          aria-label="收货订单明细"
          value={lineId}
          onChange={(e) => {
            setLine(e.target.value)
            setActive(null)
          }}
        >
          <option value="">选择订单明细</option>
          {lines.map((l) => (
            <option key={l.id} value={l.id}>
              #{l.line_no} {names.get(l.device_model_revision_id) ?? l.device_model_revision_id}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="col-span-12">
        <AssetLocationPicker value={location} onChange={setLocation} />
      </div>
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
            disabled={!accepting || !active || !db || !can("receipts:evidence")}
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
            disabled={!db || !lineId || pending > failed.length}
            onChange={async (e) => {
              const files = Array.from(e.target.files ?? [])
              e.target.value = ""
              if (!files.length) return
              try {
                const items = await fetchAllPages((p) => quickItems(order, p, "", true))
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
      {failed[0] && db && (
        <div className="col-span-12 text-destructive">
          待处理 {failed.length} 条 · {failed[0].message}
          <Button
            variant="outline"
            onClick={() =>
              confirm({
                title: "移除这条失败的本机操作？",
                description: "如操作含有未上传的照片，本机会移除此照片。其他记录保留。",
                confirmText: "移除",
                onConfirm: async () => {
                  await queueOperation(db, "readwrite", (store) => store.delete(failed[0].key))
                  await sync()
                },
              })
            }
          >
            移除失败操作
          </Button>
          <Button
            variant="outline"
            onClick={async () => {
              const key = failed[0].key
              const entry: QueueEntry = await queueOperation(db, "readonly", (s) => s.get(key))
              if (entry) {
                delete entry.failure
                await queueOperation(db, "readwrite", (s) => s.put(entry, key))
                await sync()
              }
            }}
          >
            重新同步此条
          </Button>
        </div>
      )}
      {list.isError && <p className="col-span-12 text-destructive">设备列表加载失败</p>}
      {error && (
        <div className="col-span-12 text-destructive">
          {error}{" "}
          <Button variant="outline" onClick={() => void sync()}>
            重试同步
          </Button>
        </div>
      )}
      <div className="col-span-12 grid gap-2 sm:flex">
        <Input
          placeholder="查询已登记 SN"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            setPage(1)
          }}
        />
        {can("receipts:complete") && (
          <Button
            disabled={!accepting || !db || pending > failed.length}
            onClick={() => void submit()}
          >
            核验并分批入库
          </Button>
        )}
      </div>
      <ul className="col-span-12 min-w-0 max-h-80 overflow-y-auto sm:max-h-64">
        {list.data?.data.items.map((item) => (
          <li
            className="grid min-w-0 grid-cols-2 items-center gap-2 border-b py-2 sm:flex sm:justify-between"
            key={item.id}
          >
            <label className="col-span-2 min-w-0 break-all">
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
            {!item.receipt_id && can("receipts:evidence") && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setActive({ id: item.id, serial: item.serial_number })
                  photoSection.current?.scrollIntoView({ block: "center" })
                }}
              >
                选择补拍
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
                      await client.invalidateQueries({ queryKey: ["quick-items", order] })
                    },
                  })
                }
              >
                撤回
              </Button>
            )}
            <span className="order-first col-span-2 text-sm text-muted-foreground sm:order-none">
              {item.photo_count} 张照片 ·{" "}
              {item.receipt_id ? <Link to={`/receipts/${item.receipt_id}`}>已入库</Link> : "待核验"}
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
    </section>
  )
}
