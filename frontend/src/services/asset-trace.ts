import { exactDeviceMatches, type TraceLabel, type TraceKind } from "@/lib/asset-label"
import { arrivalOrdersService, type ArrivalOrderDTO } from "./arrival-orders"
import { assetsService, type AssetDeviceDTO, type AssetPartDetailDTO } from "./assets"
import { receiptsService, type ReceiptDTO } from "./receipts"
import { mountsService, type MountOrder } from "./work-orders"
import type { Envelope, PageData } from "./types"

export type TraceMatch =
  | { kind: "device"; record: AssetDeviceDTO }
  | { kind: "component"; record: AssetPartDetailDTO }
  | { kind: "receipt"; record: ReceiptDTO }
  | { kind: "order"; record: ArrivalOrderDTO }
  | { kind: "work"; record: MountOrder }

// A label can be shared by a device and a component. Keep exact matches from
// each authorized ledger even when another source is temporarily unavailable.
export async function lookupTrace(label: TraceLabel, allowed: TraceKind[], signal: AbortSignal) {
  const jobs: { kind: TraceKind; load: () => Promise<TraceMatch[]> }[] = []
  const incomplete: TraceKind[] = []
  const add = (kind: TraceKind, load: () => Promise<TraceMatch[]>) => {
    if (allowed.includes(kind)) jobs.push({ kind, load })
  }
  if ("id" in label) {
    const { id, kind } = label
    add(kind, async () => {
      switch (kind) {
        case "device":
          return [{ kind, record: (await assetsService.getDevice(id, signal)).data }]
        case "component":
          return [{ kind, record: (await assetsService.getComponent(id, signal)).data }]
        case "receipt":
          return [{ kind, record: (await receiptsService.get(id, signal)).data }]
        case "order":
          return [{ kind, record: (await arrivalOrdersService.get(id, signal)).data }]
        case "work":
          return [{ kind, record: (await mountsService.detail(id, signal)).data }]
      }
    })
  } else {
    const params = { search: label.search, page: 1, page_size: 100 }
    const key = label.search.toUpperCase()
    async function rows<T>(kind: TraceKind, request: Promise<Envelope<PageData<T>>>) {
      const { data } = await request
      if (data.total > data.items.length) incomplete.push(kind)
      return data.items
    }
    add("device", async () =>
      exactDeviceMatches(await rows("device", assetsService.listDevices(params, signal)), key).map(
        (record) => ({ kind: "device", record }),
      ),
    )
    add("component", async () =>
      (await rows("component", assetsService.listComponents(params, signal)))
        .filter(
          (p) => p.internal_code.toUpperCase() === key || p.serial_number?.toUpperCase() === key,
        )
        .map((record) => ({ kind: "component", record })),
    )
    if (key.startsWith("RCV-"))
      add("receipt", async () =>
        (await rows("receipt", receiptsService.list(params, signal)))
          .filter((r) => r.number.toUpperCase() === key)
          .map((record) => ({ kind: "receipt", record })),
      )
    if (key.startsWith("ARR-"))
      add("order", async () =>
        (await rows("order", arrivalOrdersService.list(params, signal)))
          .filter((o) => o.number.toUpperCase() === key)
          .map((record) => ({ kind: "order", record })),
      )
    if (key.startsWith("WO-"))
      add("work", async () =>
        (await rows("work", mountsService.list(params, signal)))
          .filter((w) => w.number.toUpperCase() === key)
          .map((record) => ({ kind: "work", record })),
      )
  }

  const results = await Promise.allSettled(jobs.map((job) => job.load()))
  signal.throwIfAborted()
  const failed: TraceKind[] = []
  const matches = results.flatMap((result, i) => {
    if (result.status === "fulfilled") return result.value
    failed.push(jobs[i].kind)
    return []
  })
  return { matches, failed, incomplete }
}
