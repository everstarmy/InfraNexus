import { useState } from "react"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import type { ReceiptResultDTO } from "@/services/receipts"
import type { QuickQueueFailure } from "./use-quick-receiving-queue"

const failureTitle: Record<QuickQueueFailure["kind"], string> = {
  scan: "登记失败",
  batch: "号段登记失败",
  photo: "照片同步失败",
  submit: "入库待处理",
}
const pageSize = 10

export function QuickReceivingFailures({
  failures,
  accepting,
  allowReview,
  submitting,
  onRetry,
  onRemove,
  onLocate,
}: {
  failures: QuickQueueFailure[]
  accepting: boolean
  allowReview: boolean
  submitting: boolean
  onRetry: (failure: QuickQueueFailure) => void
  onRemove: (failure: QuickQueueFailure) => void
  onLocate: (serial: string, line?: string) => void
}) {
  const [page, setPage] = useState(1)
  const last = Math.max(1, Math.ceil(failures.length / pageSize))
  const shown = Math.min(last, page)
  if (!failures.length)
    return (
      <p className="rounded-lg border px-3 py-4 text-sm text-muted-foreground">
        当前筛选下没有本机失败记录。
      </p>
    )

  return (
    <div className="grid min-w-0 gap-3">
      <p className="text-sm text-muted-foreground">本机失败操作 {failures.length} 条</p>
      <ul className="divide-y rounded-lg border px-3">
        {failures.slice((shown - 1) * pageSize, shown * pageSize).map((failure) => (
          <li key={String(failure.storageKey)} className="grid min-w-0 gap-2 py-3 text-sm">
            <div>
              <p className="font-medium">{failureTitle[failure.kind]}</p>
              <p className="break-words text-destructive">{failure.message}</p>
            </div>
            {failure.receipt && (
              <Link
                className="w-fit text-primary underline underline-offset-4"
                to={`/receipts/${failure.receipt.receipt_id}`}
              >
                查看同批已入库的 {failure.receipt.accepted_device_count} 台
              </Link>
            )}
            {failure.issues.length ? (
              <ul className="grid gap-1 border-l pl-3">
                {failure.issues.map((issue, index) => (
                  <li
                    key={`${issue.item_id}:${issue.reason}:${index}`}
                    className="flex min-w-0 flex-wrap items-center gap-2"
                  >
                    <span className="min-w-0 break-all">
                      {issue.serial_number || issue.item_id} · {issue.message}
                    </span>
                    {issue.serial_number && (
                      <Button
                        size="sm"
                        variant="link"
                        onClick={() => onLocate(issue.serial_number!, issue.line_id)}
                      >
                        定位设备
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : failure.serials.length === 1 ? (
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="break-all font-mono">{failure.serials[0]}</span>
                {failure.kind === "photo" && (
                  <Button
                    size="sm"
                    variant="link"
                    onClick={() => onLocate(failure.serials[0], failure.lines[0])}
                  >
                    定位设备
                  </Button>
                )}
              </span>
            ) : (
              <details>
                <summary className="cursor-pointer">
                  查看关联的 {failure.serials.length} 个序列号
                </summary>
                <p className="mt-1 break-all font-mono text-muted-foreground">
                  {failure.serials.join("、")}
                </p>
              </details>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={
                  failure.kind === "photo"
                    ? !allowReview
                    : !accepting || (failure.kind === "submit" && submitting)
                }
                onClick={() => onRetry(failure)}
              >
                {failure.kind === "submit" ? "重新核验本批" : "重试此条"}
              </Button>
              <Button variant="ghost" onClick={() => onRemove(failure)}>
                移除失败记录
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {last > 1 && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={shown === 1} onClick={() => setPage(shown - 1)}>
            上一页失败记录
          </Button>
          <span className="text-sm text-muted-foreground">
            {shown} / {last}
          </span>
          <Button variant="outline" disabled={shown === last} onClick={() => setPage(shown + 1)}>
            下一页失败记录
          </Button>
        </div>
      )}
    </div>
  )
}

export function QuickReceivingResults({ receipts }: { receipts: ReceiptResultDTO[] }) {
  if (!receipts.length) return null
  const devices = receipts.reduce((count, receipt) => count + receipt.accepted_device_count, 0)
  return (
    <details className="rounded-lg border px-3 py-2.5 text-sm">
      <summary className="cursor-pointer font-medium">
        本次已入库 {devices} 台 · {receipts.length} 个验收批次
      </summary>
      <ul className="mt-2 grid max-h-40 gap-2 overflow-y-auto">
        {receipts.map((receipt, index) => (
          <li key={receipt.receipt_id} className="flex flex-wrap items-center gap-2">
            <Link
              className="text-primary underline underline-offset-4"
              to={`/receipts/${receipt.receipt_id}`}
            >
              查看第 {receipts.length - index} 批验收单
            </Link>
            <span className="text-muted-foreground">{receipt.accepted_device_count} 台已入库</span>
          </li>
        ))}
      </ul>
    </details>
  )
}
