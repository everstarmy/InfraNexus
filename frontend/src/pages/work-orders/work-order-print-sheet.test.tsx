// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { MountFact, MountOrderDetail, WorkOrderTask } from "@/services/work-orders"
import { WorkOrderPrintDialog, WorkOrderPrintSheet } from "./work-order-print-sheet"

const sampleTask1: WorkOrderTask = {
  id: "task-1",
  order_id: "ord-1",
  task_type: "device.configuration",
  stage_order: 1,
  sequence: 1,
  title: "Wave 1 扩容内存并拆除旧硬盘",
  state: "executing",
  execution_mode: "manual",
  assignee_name: "张三",
  payload: {
    destination: { warehouse_id: "wh-1", bin_id: "bin-1" },
    items: [
      {
        device_id: "dev-1",
        parts: [
          { part_id: "p-add-1", operation: "install", slot_key: "DIMM-B1" },
          { part_id: "p-rem-1", operation: "remove" },
        ],
      },
    ],
  },
  created_at: "2026-11-27T08:00:00Z",
  updated_at: "2026-11-27T08:00:00Z",
}

const sampleTask2: WorkOrderTask = {
  id: "task-2",
  order_id: "ord-1",
  task_type: "device.relocate",
  stage_order: 2,
  sequence: 1,
  title: "Wave 2 迁柜至 B05",
  state: "completed",
  execution_mode: "manual",
  assignee_name: "李四",
  payload: {
    items: [{ device_id: "dev-1", rack_id: "rack-b05", start_unit: 10, height_u: 2 }],
  },
  created_at: "2026-11-27T08:00:00Z",
  updated_at: "2026-11-27T08:00:00Z",
}

const sampleOrder: MountOrderDetail = {
  id: "ord-1",
  number: "WO-2026-8888",
  order_kind: "mixed",
  title: "核心集群节点扩容与迁柜",
  notes: "施工前请先佩戴防静电手环并复核双路供电",
  workflow_template_id: "wf-1",
  state: "executing",
  created_by: "u-creator",
  creator_name: "王发起",
  approved_by_name: "赵审批",
  approved_at: "2026-11-27T09:00:00Z",
  version: 2,
  created_at: "2026-11-27T08:00:00Z",
  updated_at: "2026-11-27T09:00:00Z",
  tasks: [sampleTask1, sampleTask2],
  actions: [],
  approval_steps: [],
  latest_facts: [],
  preview: { ready: true, tasks: [], issues: [] },
  device_context: {
    "dev-1": {
      id: "dev-1",
      asset_code: "DEV-0001",
      serial_number: "SN-R750-99",
      manufacturer_name: "Dell",
      model_name: "PowerEdge R750",
      rack_id: "rack-b03",
      rack_path: "主中心 / 1号楼 / 101机房 / B03机柜",
      start_unit: 1,
      height_u: 2,
      lifecycle_state: "in_service",
      version: 1,
    },
  },
  rack_context: {
    "rack-b05": {
      id: "rack-b05",
      name: "B05机柜",
      path: "主中心 / 1号楼 / 101机房 / B05机柜",
      height_u: 42,
      free_units: 38,
      active: true,
    },
  },
  part_context: {
    "p-add-1": {
      id: "p-add-1",
      internal_code: "P-ADD-1",
      serial_number: "SN-DDR5-01",
      part_model_revision_id: "rev-1",
      model_name: "DDR5 64GB",
      manufacturer_name: "Samsung",
      kind: "memory",
      spec: { schema_version: 1 },
      placement: "stored",
      custody_path: "1F备件库 / A1 / L2",
    },
    "p-rem-1": {
      id: "p-rem-1",
      internal_code: "P-REM-1",
      serial_number: "SN-HDD-09",
      part_model_revision_id: "rev-2",
      model_name: "SATA 4TB",
      manufacturer_name: "Seagate",
      kind: "disk",
      spec: { schema_version: 1 },
      placement: "installed",
      slot_key: "BAY-02",
    },
  },
  warehouse_context: { "wh-1": "1F备件库" },
  bin_context: { "bin-1": "1F备件库 / A1 / L2" },
}

describe("WorkOrderPrintSheet & WorkOrderPrintDialog", () => {
  let container: HTMLDivElement | null = null
  let root: ReturnType<typeof createRoot> | null = null

  beforeEach(() => {
    vi.restoreAllMocks()
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
    }
    container?.remove()
    root = null
    container = null
  })

  const waveGroups = [
    { stage: 1, tasks: [sampleTask1] },
    { stage: 2, tasks: [sampleTask2] },
  ]

  it("renders paper sheet with material pickup/return list, device model/SN instructions, and sign-off block", () => {
    act(() => {
      root!.render(
        <WorkOrderPrintSheet
          order={sampleOrder}
          waveGroups={waveGroups}
          factsBySubject={new Map<string, MountFact>()}
        />,
      )
    })

    const text = container!.textContent ?? ""
    expect(text).toContain("WO-2026-8888")
    expect(text).toContain("核心集群节点扩容与迁柜")
    expect(text).toContain("施工前领料与退库清单")
    expect(text).toContain("Samsung DDR5 64GB")
    expect(text).toContain("SN-DDR5-01")
    expect(text).toContain("1F备件库 / A1 / L2")
    expect(text).toContain("Dell PowerEdge R750")
    expect(text).toContain("SN: SN-R750-99")
    expect(text).toContain("[+ 加装]")
    expect(text).toContain("[- 拆除]")
    expect(text).toContain("B05机柜")
    expect(text).toContain("现场执行人签字")
    expect(text).toContain("验收人签字")
  })

  it("filters out completed items when onlyPending is true and triggers window.print from dialog", async () => {
    const printSpy = vi.fn()
    Object.defineProperty(window, "print", { value: printSpy, configurable: true, writable: true })
    act(() => {
      root!.render(
        <WorkOrderPrintDialog
          open
          order={sampleOrder}
          waveGroups={waveGroups}
          factsBySubject={new Map<string, MountFact>()}
          onClose={vi.fn()}
        />,
      )
    })

    expect(document.body.textContent).toContain("Wave 2 迁柜至 B05")

    // Toggle "仅打印待执行条目" -> Wave 2 (already completed) disappears
    const toggle = document.getElementById("print-only-pending")!
    await act(async () => {
      toggle.click()
    })
    expect(document.body.textContent).not.toContain("Wave 2 迁柜至 B05")
    expect(document.body.textContent).toContain("Wave 1 扩容内存并拆除旧硬盘")

    // Click "立即打印 / 导出 PDF" -> triggers window.print
    const printBtn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("立即打印"),
    )
    await act(async () => {
      printBtn!.click()
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80))
    })
    expect(printSpy).toHaveBeenCalledTimes(1)
  })

  it("shows a helpful empty-state message when onlyPending filters out all completed tasks", () => {
    act(() => {
      root!.render(
        <WorkOrderPrintSheet
          order={{ ...sampleOrder, tasks: [sampleTask2] }}
          waveGroups={[{ stage: 2, tasks: [sampleTask2] }]}
          factsBySubject={new Map<string, MountFact>()}
          onlyPending
        />,
      )
    })

    expect(container!.textContent).toContain("当前工单所有现场施工条目均已报工完成，暂无待执行项")
  })
})
