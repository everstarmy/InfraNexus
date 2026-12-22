import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { DataTable, type ColumnDef } from "@/components/data-table"
import { useConfirm } from "@/components/common/confirm-dialog"
import { getErrorMessage } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import {
  cableBatch,
  type BatchMode,
  type CableBatchResult,
  type CableCheck,
} from "@/services/cabling"
import { createIdempotencyKey } from "@/services/receiving-metadata"
import { createBlankTask } from "@/pages/work-orders/task-registry"
import { headings, downloadSheet, parseBook } from "./sheets"

export function Batch({ mode }: { mode: BatchMode }) {
  const [rows, setRows] = useState<string[][]>([])
  const [report, setReport] = useState<CableBatchResult>()
  const [busy, setBusy] = useState(false)
  const [key, setKey] = useState("")
  const [editing, setEditing] = useState<number>()
  const client = useQueryClient()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const wiring = mode === "wiring"
  const header = headings[mode]
  async function review(file?: File) {
    setBusy(true)
    setReport(undefined)
    setEditing(undefined)
    try {
      const next = file ? await parseBook(file, mode) : rows
      setRows(next)
      setKey(createIdempotencyKey("cabling-batch"))
      setReport(await cableBatch(mode, next))
    } catch (e) {
      if (file) setRows([])
      notify.error(
        e instanceof Error && !("isAxiosError" in e)
          ? e.message
          : getErrorMessage(e, "预检失败，请检查工作簿"),
      )
    } finally {
      setBusy(false)
    }
  }
  async function submit() {
    if (!report?.ready || busy) return
    if (wiring) {
      const initialTasks = report.rows.map((row, i) => ({
        ...createBlankTask("cabling.change", i + 1),
        payload: row.work!,
      }))
      navigate("/work-orders/new?task_type=cabling.change", {
        state: { initialTasks, returnTo: "/assets/cabling?view=bulk&mode=wiring" },
      })
      return
    }
    if (
      !(await confirm({
        title: "确认导入配线资源？",
        description: "将新增 " + rows.length + " 条资源。任一行校验失败时整批回滚。",
        confirmText: "确认导入",
      }))
    )
      return
    setBusy(true)
    try {
      const result = await cableBatch("batch", rows, { key, hash: report.hash })
      notify.success("已导入 " + result.imported + " 条资源")
      setRows([])
      setReport(undefined)
      void client.invalidateQueries({ queryKey: ["cabling"] })
    } catch (e) {
      notify.error(getErrorMessage(e, "导入失败，请重新核对"))
    } finally {
      setBusy(false)
    }
  }
  const columns: ColumnDef<CableCheck>[] = [
    { accessorKey: "row", header: "Excel 行" },
    { id: "name", header: "内容", accessorFn: (r) => r.summary || rows[r.row - 2].join(" · ") },
    {
      id: "result",
      header: "预检",
      cell: ({ row }) =>
        row.original.error ? (
          <span className="text-destructive">{row.original.error}</span>
        ) : report ? (
          "通过"
        ) : (
          "待复验"
        ),
    },
    {
      id: "edit",
      header: "操作",
      cell: ({ row }) => (
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => setEditing(row.original.row - 2)}
        >
          修正
        </Button>
      ),
    },
  ]
  const failed = report?.rows.filter((r) => r.error) ?? []
  return (
    <div className="space-y-3">
      <section className="space-y-3 rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            onClick={() => void downloadSheet(wiring ? "接线任务" : "配线资源", header)}
          >
            下载模板
          </Button>
          <Input
            aria-label="导入 Excel"
            className="max-w-sm"
            type="file"
            accept=".xlsx"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ""
              if (file) void review(file)
            }}
          />
          <Button variant="outline" disabled={busy || !rows.length} onClick={() => void review()}>
            重新预检
          </Button>
          {failed.length > 0 && (
            <Button
              variant="outline"
              onClick={() =>
                void downloadSheet(
                  "待修正行",
                  header,
                  failed.map((r) => rows[r.row - 2]),
                )
              }
            >
              导出错误行
            </Button>
          )}
          <Button disabled={busy || !report?.ready} onClick={() => void submit()}>
            {wiring ? "生成布线工单" : "整批导入"}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          每批最多 64 行，读取首个工作表。
          {wiring
            ? "操作填 connect、move 或 disconnect。使用标签页导出的标识或完整名称，拆线时留空目标。生成后请在工单中核对并提交。"
            : "类型填 odf、panel、patch 或 trunk。机房和机柜编号可在位置清单中导出。配线架映射初始未知。"}
        </p>
        <div className="space-y-1 rounded-md bg-muted p-3 font-mono text-xs break-all">
          {wiring ? (
            "connect | J01 / A1 | F01 / 盘1 / 口1 / 前"
          ) : (
            <>
              <p>odf | F01 | 主架 | 机房 UUID | 留空 | 1 | 12 | LC-DUPLEX</p>
              <p>patch | J01 | OS2 | 3 | 2 | LC-DUPLEX | LC-DUPLEX | straight</p>
            </>
          )}
        </div>
      </section>
      {editing !== undefined && (
        <fieldset disabled={busy} className="grid grid-cols-12 gap-3 rounded-lg border p-4">
          <legend className="px-2 text-sm">修正第 {editing + 2} 行</legend>
          {header.map((h, i) => (
            <label key={h} className="col-span-12 grid gap-1 text-xs sm:col-span-6 xl:col-span-3">
              {h}
              <Input
                value={rows[editing][i]}
                onChange={(e) => {
                  const value = e.target.value
                  setReport(undefined)
                  setRows(
                    rows.map((row, n) =>
                      n === editing ? row.map((v, j) => (j === i ? value : v)) : row,
                    ),
                  )
                }}
              />
            </label>
          ))}
          <div className="col-span-12">
            <Button onClick={() => void review()}>修正后复验整批</Button>
          </div>
        </fieldset>
      )}
      <DataTable
        columns={columns}
        data={
          report?.rows ?? rows.map((r, i) => ({ row: i + 2, error: "", summary: r.join(" · ") }))
        }
        getRowId={(r) => String(r.row)}
        toolbarTitle={
          report ? "共 " + rows.length + " 行 · " + failed.length + " 行待修正" : "导入预检"
        }
        hideRefresh
        loading={busy}
        emptyTitle="等待选择工作簿"
        emptyDescription="预检不会写入资源，也不会预占端口。"
      />
    </div>
  )
}
