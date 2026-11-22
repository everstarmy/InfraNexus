import { useState } from "react"
import type { UseQueryResult } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import type { QuickProgress, QuickProgressCounts } from "@/services/quick-receiving"

const quantityFormat = new Intl.NumberFormat("zh-CN")

function RegistrationCounts({ counts }: { counts: QuickProgressCounts }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
      {(
        [
          ["快捷登记", counts.registered_count],
          ["缺照片", counts.missing_photo_count],
          ["待核验入库", counts.ready_count],
          ["普通验收中", counts.review_count],
        ] as const
      ).map(([label, count]) => (
        <div key={label} className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="font-medium tabular-nums">{quantityFormat.format(count)}</dd>
        </div>
      ))}
    </dl>
  )
}

export function QuickReceivingProgressPanel({
  query,
  names,
  onInspectLine,
}: {
  query: UseQueryResult<QuickProgress>
  names: ReadonlyMap<string, string>
  onInspectLine: (line: string) => void
}) {
  const [showLines, setShowLines] = useState(false)
  const { data, fetchStatus, isError, isFetching, refetch } = query
  const paused = fetchStatus === "paused"
  let message = ""
  if (paused) message = data ? "待联网刷新，当前显示上次同步的进度。" : "联网后加载订单进度。"
  else if (isError) message = data ? "刷新失败，当前显示上次同步的进度。" : "订单共享进度加载失败。"
  else if (!data) message = "正在加载订单进度…"

  return (
    <section aria-label="订单共享进度" className="grid min-w-0 gap-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">订单共享进度</h3>
        <Button
          variant="outline"
          size="sm"
          disabled={paused || isFetching}
          onClick={() => void refetch()}
        >
          {isFetching ? "刷新中…" : "刷新进度"}
        </Button>
      </div>
      {message && (
        <p role="status" className="text-sm text-muted-foreground">
          {message}
        </p>
      )}
      {data && (
        <>
          <div className="grid min-w-0 gap-1.5">
            <p className="text-sm tabular-nums">
              已入库 <strong>{quantityFormat.format(data.totals.accepted_quantity)}</strong> /{" "}
              {quantityFormat.format(data.totals.planned_quantity)} 台
            </p>
            <Progress
              aria-label="订单设备入库进度"
              value={data.totals.accepted_quantity}
              max={Math.max(1, data.totals.planned_quantity)}
            />
          </div>
          <RegistrationCounts counts={data.totals} />
          {!!data.lines.length && (
            <details
              className="border-t pt-2 text-sm"
              onToggle={(event) => setShowLines(event.currentTarget.open)}
            >
              <summary className="w-fit cursor-pointer py-2 font-medium">查看订单明细进度</summary>
              {showLines && (
                <ul className="divide-y">
                  {data.lines.map((line) => (
                    <li key={line.line_id} className="grid min-w-0 gap-1.5 py-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-medium break-words">
                            #{line.line_no} {names.get(line.device_model_revision_id)}
                          </p>
                          <p className="text-muted-foreground tabular-nums">
                            已入库 {quantityFormat.format(line.accepted_quantity)} /{" "}
                            {quantityFormat.format(line.planned_quantity)} 台
                          </p>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`查看第 ${line.line_no} 条明细的登记`}
                          onClick={() => onInspectLine(line.line_id)}
                        >
                          查看登记
                        </Button>
                      </div>
                      <RegistrationCounts counts={line} />
                    </li>
                  ))}
                </ul>
              )}
            </details>
          )}
        </>
      )}
    </section>
  )
}
