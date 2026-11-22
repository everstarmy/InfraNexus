import { useCallback, useEffect, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { getErrorMessage, getErrorStatus, getReceivingError } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import { queryKeys } from "@/lib/query-keys"
import {
  openStation,
  queueOperation,
  sendQuickEntry,
  type QueueCommand,
  type QueueEntry,
  type QuickSubmitIssue,
} from "@/services/quick-receiving"
import type { ReceiptResultDTO } from "@/services/receipts"

export type QuickQueueFailure = {
  storageKey: IDBValidKey
  key: string
  kind: QueueCommand["kind"]
  message: string
  serials: string[]
  lines: string[]
  issues: QuickSubmitIssue[]
  receipt?: ReceiptResultDTO
}

type QueueStatus = {
  pendingKeys: IDBValidKey[]
  submitting: boolean
  failures: QuickQueueFailure[]
}
const emptyQueue: QueueStatus = { pendingKeys: [], submitting: false, failures: [] }

function describeFailure(storageKey: IDBValidKey, entry: QueueEntry): QuickQueueFailure {
  const { command } = entry
  let issues = entry.feedback?.issues ?? entry.issues ?? []
  let serials: string[]
  let lines: string[]
  if (command.kind === "submit") {
    const selections = new Map(command.items.map((item) => [item.id, item]))
    issues = issues.map((issue) => ({
      ...issue,
      serial_number: issue.serial_number ?? selections.get(issue.item_id)?.serial_number,
      line_id: issue.line_id ?? selections.get(issue.item_id)?.line_id,
    }))
    const items = entry.feedback
      ? command.items.filter((item) => issues.some((issue) => issue.item_id === item.id))
      : command.items
    serials = items.map(
      (item) =>
        item.serial_number ??
        issues.find((issue) => issue.item_id === item.id)?.serial_number ??
        item.id,
    )
    lines = items.flatMap((item) => (item.line_id ? [item.line_id] : []))
  } else if (command.kind === "batch") {
    serials = command.serials
    lines = [command.line]
  } else if ("id" in command.device) {
    serials = [command.device.serial]
    lines = command.device.line_id ? [command.device.line_id] : []
  } else {
    serials = [command.device.data.serial_number]
    lines = [command.device.data.line_id]
  }
  return {
    storageKey,
    key: entry.key,
    kind: command.kind,
    message: entry.failure ?? "",
    serials,
    lines,
    issues,
    receipt: entry.feedback?.receipt,
  }
}

function readQueue(db: IDBDatabase): Promise<QueueStatus> {
  return new Promise((resolve, reject) => {
    const status: QueueStatus = { pendingKeys: [], submitting: false, failures: [] }
    const tx = db.transaction("queue", "readonly")
    const request = tx.objectStore("queue").openCursor()
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return
      const entry = cursor.value as QueueEntry
      if (entry.failure) status.failures.push(describeFailure(cursor.key, entry))
      else {
        status.pendingKeys.push(cursor.key)
        if (entry.command.kind === "submit") status.submitting = true
      }
      cursor.continue()
    }
    tx.oncomplete = () => resolve(status)
    tx.onabort = () => reject(tx.error)
  })
}

// Guard the original record in the same transaction, including when another tab
// has already acknowledged the request or the operator has replaced a retry.
async function replaceEntry(
  db: IDBDatabase,
  storageKey: IDBValidKey,
  expected: Pick<QueueEntry, "key" | "failure">,
  replacement?: QueueEntry,
) {
  let changed = false
  await queueOperation(db, "readwrite", (store) => {
    const request = store.get(storageKey) as IDBRequest<QueueEntry | undefined>
    request.onsuccess = () => {
      const current = request.result
      if (!current || current.key !== expected.key || current.failure !== expected.failure) return
      if (replacement) store.put(replacement, storageKey)
      else store.delete(storageKey)
      changed = true
    }
    return request
  })
  return changed
}

function commandFailure(entry: QueueEntry, error: unknown): QueueEntry {
  const business = getReceivingError(error)
  const failure = getErrorMessage(error, "同步失败")
  const issues = business?.fields?.flatMap((field) =>
    field.item_id
      ? [
          {
            item_id: field.item_id,
            reason: field.reason,
            message: field.message,
          },
        ]
      : [],
  )
  return { ...entry, failure, issues }
}

export function useQuickReceivingQueue(order: string, operator: string) {
  const client = useQueryClient()
  const [db, setDB] = useState<IDBDatabase | null>(null)
  const [status, setStatus] = useState(emptyQueue)
  const [error, setError] = useState("")
  const [recentReceipts, setRecentReceipts] = useState<ReceiptResultDTO[]>([])
  const liveDB = useRef<IDBDatabase | null>(null)
  const running = useRef(false)

  useEffect(() => {
    let closed = false
    openStation(operator, order)
      .then((value) => {
        if (closed) value.close()
        else {
          liveDB.current = value
          setDB(value)
        }
      })
      .catch(() => {
        if (!closed) setError("本机无法保存收货记录，请检查浏览器存储")
      })
    return () => {
      closed = true
      liveDB.current?.close()
      liveDB.current = null
    }
  }, [operator, order])

  const sync = useCallback(async () => {
    if (!db || db !== liveDB.current || running.current) return
    running.current = true
    let changed = false
    let received = false
    let transient = ""
    try {
      const current = await readQueue(db)
      if (db === liveDB.current) setStatus(current)
      for (const key of current.pendingKeys) {
        if (db !== liveDB.current || !navigator.onLine) break
        const entry: QueueEntry | undefined = await queueOperation(db, "readonly", (store) =>
          store.get(key),
        )
        if (!entry || entry.failure) continue
        try {
          const feedback = await sendQuickEntry(order, entry)
          const replacement = feedback?.issues.length
            ? { ...entry, feedback, failure: `${feedback.issues.length} 台设备待处理` }
            : undefined
          const acknowledged = await replaceEntry(db, key, entry, replacement)
          const receipt = feedback?.receipt
          if (acknowledged && db === liveDB.current) {
            if (receipt) {
              received = true
              setRecentReceipts((prev) => [receipt, ...prev])
            }
            if (feedback?.duplicate) {
              notify.info(
                `${feedback.duplicate.serial_number} 已登记`,
                entry.command.kind === "photo" ? "照片已同步至原登记。" : "已沿用原登记。",
              )
            }
          }
          changed = true
        } catch (cause) {
          const httpStatus = getErrorStatus(cause)
          if (!httpStatus || httpStatus >= 500 || [401, 408, 429].includes(httpStatus)) {
            transient = getErrorMessage(cause, "同步暂不可用，稍后自动重试")
            break
          }
          await replaceEntry(db, key, entry, commandFailure(entry, cause))
        }
      }
      if (db === liveDB.current) {
        const latest = await readQueue(db)
        if (db === liveDB.current) {
          setStatus(latest)
          setError(
            transient ||
              (!navigator.onLine && latest.pendingKeys.length ? "当前离线，联网后继续同步" : ""),
          )
        }
      }
    } catch {
      if (db === liveDB.current) setError("本地队列读取失败，请重试")
    } finally {
      running.current = false
    }
    if (changed && db === liveDB.current) {
      const keys = [
        ["quick-items", order],
        ["quick-camera-item", order],
        queryKeys.quickReceivingProgress(order),
      ]
      await Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey })))
      if (received) {
        await Promise.all(
          [
            queryKeys.arrivalOrdersAll,
            queryKeys.receiptsAll,
            queryKeys.assetDevicesAll,
            queryKeys.assetComponentsAll,
          ].map((queryKey) => client.invalidateQueries({ queryKey })),
        )
      }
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
    if (!db || db !== liveDB.current) throw new Error("本机存储未就绪")
    if (!entries.length) return
    const requests: IDBRequest<IDBValidKey>[] = []
    await queueOperation(db, "readwrite", (store) => {
      for (const entry of entries) requests.push(store.add(entry))
      return requests[requests.length - 1]
    })
    if (db === liveDB.current) {
      setStatus((prev) => ({
        ...prev,
        pendingKeys: Array.from(
          new Set([...prev.pendingKeys, ...requests.map((request) => request.result)]),
        ),
        submitting: prev.submitting || entries.some((entry) => entry.command.kind === "submit"),
      }))
      if (navigator.onLine) void sync()
      else setError("当前离线，联网后继续同步")
    }
  }

  async function getFailedEntry(failure: QuickQueueFailure) {
    if (!db) return
    const entry: QueueEntry | undefined = await queueOperation(db, "readonly", (store) =>
      store.get(failure.storageKey),
    )
    return entry?.key === failure.key && entry.failure ? entry : undefined
  }

  async function resolveFailure(
    failure: QuickQueueFailure,
    entry: QueueEntry,
    replacement?: QueueEntry,
  ) {
    if (!db || !(await replaceEntry(db, failure.storageKey, entry, replacement))) return
    setStatus(await readQueue(db))
    void sync()
  }

  return {
    db,
    pending: status.pendingKeys.length,
    submitting: status.submitting,
    failures: status.failures,
    error,
    recentReceipts,
    enqueue,
    sync,
    getFailedEntry,
    resolveFailure,
  }
}
