import { api } from "./api"
import {
  createIdempotencyKey,
  idempotencyHeaders,
  type AssetLocationInput,
} from "./receiving-metadata"
import type { Envelope, PageData } from "./types"
import type { ArrivalOrderState } from "./arrival-orders"
import type { ReceiptResultDTO } from "./receipts"

export const QUICK_RECEIVING_REFRESH_MS = 5000

export type Scan = { serial_number: string; line_id: string; location: AssetLocationInput }
export type QuickItem = {
  id: string
  version: number
  line_id: string
  serial_number: string
  operator_id: string
  photo_count: number
  receipt_id: string | null
  review_item_id?: string
}
type QuickScanResult = QuickItem & { already_registered?: boolean }

export type QuickProgressCounts = {
  planned_quantity: number
  registered_count: number
  missing_photo_count: number
  ready_count: number
  review_count: number
  accepted_quantity: number
}

export type QuickProgress = {
  state: ArrivalOrderState
  order_version: number
  totals: QuickProgressCounts
  lines: (QuickProgressCounts & {
    line_id: string
    line_no: number
    device_model_revision_id: string
  })[]
  operators: { id: string; name: string }[]
}

export async function quickProgress(order: string, signal?: AbortSignal) {
  const { data } = await api.get<unknown, Envelope<QuickProgress>>(
    `/receiving-jobs/${order}/progress`,
    { signal },
  )
  return data
}

export type Selection = Pick<QuickItem, "id" | "version"> &
  Partial<Pick<QuickItem, "line_id" | "serial_number">>
export type DeviceScan = { key: string; data: Scan }
export type PhotoTarget = DeviceScan | { id: string; serial: string; line_id?: string }
export type QuickSubmitIssue = {
  item_id: string
  line_id?: string
  serial_number?: string
  reason: string
  message: string
  current_version?: number
}
export type QuickSubmitFeedback = { receipt?: ReceiptResultDTO; issues: QuickSubmitIssue[] }
type QuickCommandFeedback = QuickSubmitFeedback & { duplicate?: QuickItem }
export type QueueCommand =
  | { kind: "scan"; device: DeviceScan }
  | { kind: "batch"; serials: string[]; line: string; location: AssetLocationInput }
  | { kind: "photo"; device: PhotoTarget; file: File }
  | { kind: "submit"; items: Selection[]; partial?: boolean }
export type QueueEntry = {
  key: string
  command: QueueCommand
  failure?: string
  issues?: QuickSubmitIssue[]
  feedback?: QuickSubmitFeedback
}

function scan(order: string, device: DeviceScan): Promise<Envelope<QuickScanResult>> {
  return api.post(`/receiving-jobs/${order}/scans`, device.data, {
    headers: idempotencyHeaders(device.key),
  })
}

export async function sendQuickEntry(
  order: string,
  entry: QueueEntry,
): Promise<QuickCommandFeedback | undefined> {
  const root = `/receiving-jobs/${order}`
  const command = entry.command
  if (command.kind === "batch") {
    await api.post(
      root + "/scans/batch",
      { line_id: command.line, location: command.location, serial_numbers: command.serials },
      { headers: idempotencyHeaders(entry.key) },
    )
    return
  }
  if (command.kind === "submit") {
    const body = { items: command.items.map(({ id, version }) => ({ id, version })) }
    const config = { headers: idempotencyHeaders(entry.key), timeout: 180000 }
    if (command.partial) {
      const { data } = await api.post<unknown, Envelope<QuickSubmitFeedback>>(
        root + "/submit-batch",
        body,
        config,
      )
      return data
    }
    const { data } = await api.post<unknown, Envelope<ReceiptResultDTO>>(
      root + "/submit",
      body,
      config,
    )
    return { receipt: data, issues: [] }
  }
  const device = "id" in command.device ? command.device : (await scan(order, command.device)).data
  if (command.kind === "photo") {
    const form = new FormData()
    form.append("file", command.file)
    await api.post(`${root}/items/${device.id}/photos`, form, {
      headers: { ...idempotencyHeaders(entry.key), "Content-Type": "multipart/form-data" },
    })
  }
  if ("already_registered" in device && device.already_registered) {
    return { duplicate: device, issues: [] }
  }
}

export type QuickItemState = "pending" | "missing_photo" | "ready" | "review" | "accepted"
type QuickItemsFilters = {
  search?: string
  line?: string
  operator?: string
  state?: QuickItemState
  itemIds?: string[]
}

export function quickItems(
  order: string,
  page: number,
  filters: QuickItemsFilters = {},
  signal?: AbortSignal,
): Promise<Envelope<PageData<QuickItem>>> {
  return api.get(`/receiving-jobs/${order}/items`, {
    params: {
      page,
      page_size: 100,
      search: filters.search,
      line_id: filters.line,
      operator_id: filters.operator,
      state: filters.state,
      item_ids: filters.itemIds?.join(","),
    },
    signal,
  })
}

export function selectionOf({ id, version, serial_number, line_id }: QuickItem): Selection {
  return { id, version, serial_number, line_id }
}

export function transferQuickItem(order: string, item: QuickItem, reason: string, key: string) {
  return api.post<
    unknown,
    Envelope<{ quick_item_id: string; receipt_id: string; receipt_item_id: string }>
  >(
    `/receiving-jobs/${order}/items/${item.id}/transfer`,
    { expected_version: item.version, reason },
    { headers: idempotencyHeaders(key) },
  )
}

export async function findQuickItem(
  order: string,
  line: string,
  serial: string,
  signal: AbortSignal,
) {
  const { data } = await api.get<unknown, Envelope<PageData<QuickItem>>>(
    `/receiving-jobs/${order}/items`,
    {
      params: { page: 1, page_size: 1, line_id: line, serial_number: serial },
      signal,
    },
  )
  return data.items[0] ?? null
}

// Take one snapshot when a camera session opens, including photos queued by older clients.
// Retain only device identifiers. A scan never has to walk the backlog or read image bytes.
export function queuedPhotoTargets(db: IDBDatabase, line: string) {
  const serials = new Set<string>()
  const itemIds = new Set<string>()
  return new Promise<{ serials: Set<string>; itemIds: Set<string> }>((resolve, reject) => {
    const tx = db.transaction("queue", "readonly")
    const request = tx.objectStore("queue").openCursor()
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return
      const { command } = cursor.value as QueueEntry
      if (command.kind === "photo") {
        const { device } = command
        if ("id" in device) {
          itemIds.add(device.id)
          if (device.line_id === line) serials.add(device.serial.toUpperCase())
        } else if (device.data.line_id === line) {
          serials.add(device.data.serial_number.toUpperCase())
        }
      }
      cursor.continue()
    }
    tx.oncomplete = () => resolve({ serials, itemIds })
    tx.onabort = () => reject(tx.error)
  })
}

// Separate stores by authenticated operator and order. A transaction must commit
// before the station displays that a scan or picture is safely queued.
export async function openStation(operator: string, order: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(`infranexus-receiving-${operator}-${order}`, 1)
    request.onupgradeneeded = () =>
      request.result.createObjectStore("queue", { autoIncrement: true })
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
}

export function queueOperation<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("queue", mode)
    const request = run(tx.objectStore("queue"))
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error ?? request.error)
    tx.onerror = () => reject(tx.error ?? request.error)
  })
}

export function splitQuickSubmission(
  items: QuickItem[],
  componentCounts: Map<string, number>,
): Selection[][] {
  const batches: Selection[][] = []
  let batch: Selection[] = []
  let parts = 0
  const seen = new Set<string>()
  for (const item of items) {
    if (item.receipt_id || !item.photo_count || seen.has(item.id)) continue
    const count = componentCounts.get(item.line_id)
    if (count === undefined || count > 4096) throw new Error("无法确定订单配置或单台组件数量超限")
    if (batch.length === 50 || parts + count > 4096) {
      batches.push(batch)
      batch = []
      parts = 0
    }
    seen.add(item.id)
    batch.push(selectionOf(item))
    parts += count
  }
  if (batch.length) batches.push(batch)
  return batches
}

export function serialRange(first: string, last: string): string[] {
  const start = /^(.*?)([0-9]+)$/.exec(first.trim())
  const end = /^(.*?)([0-9]+)$/.exec(last.trim())
  if (
    !start ||
    !end ||
    start[1] !== end[1] ||
    start[2].length !== end[2].length ||
    !/^[!-~]{1,128}$/.test(first.trim()) ||
    last.trim().length > 128
  )
    throw new Error("起止 SN 需有相同前缀和相同位数的数字后缀")
  const from = BigInt(start[2])
  const count = BigInt(end[2]) - from + 1n
  if (count < 1n || count > 10000n) throw new Error("一个号段须包含 1 至 10000 台设备")
  return Array.from(
    { length: Number(count) },
    (_, i) => start[1] + (from + BigInt(i)).toString().padStart(start[2].length, "0"),
  )
}

export function discardQuickItem(order: string, item: QuickItem) {
  return api.delete(`/receiving-jobs/${order}/items/${item.id}`, {
    params: { expected_version: item.version },
  })
}

export function matchReceivingPhotos(
  files: File[],
  items: QuickItem[],
  lineID: string,
): QueueEntry[] {
  const targets = new Map<string, QuickItem | null>()
  for (const item of items) {
    if (item.receipt_id || item.line_id !== lineID) continue
    const key = item.serial_number.toUpperCase()
    targets.set(key, targets.has(key) ? null : item)
  }
  const counts = new Map<string, number>()
  return files.map((file) => {
    if (!file.size || file.size > 10485760 || !["image/jpeg", "image/png"].includes(file.type))
      throw new Error(file.name + "：请选择 10 MiB 以内的 JPEG 或 PNG")
    const sn = file.name.replace(/\.(?:png|jpe?g)$/i, "").toUpperCase()
    const item = targets.get(sn)
    if (!item) throw new Error(file.name + "：在所选订单明细中未匹配到唯一待验设备")
    const count = (counts.get(sn) ?? item.photo_count) + 1
    if (count > 20) throw new Error(file.name + "：每台设备最多 20 张照片")
    counts.set(sn, count)
    return {
      key: createIdempotencyKey("photo"),
      command: {
        kind: "photo",
        device: { id: item.id, serial: item.serial_number, line_id: item.line_id },
        file,
      },
    }
  })
}
