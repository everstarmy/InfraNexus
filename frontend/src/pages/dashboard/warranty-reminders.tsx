import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { cn } from "@/lib/utils"
import { buckets, renewals, renewalUrl, type RenewalBucket } from "@/services/warranty-renewals"
import { queryKeys } from "@/lib/query-keys"

const bucketTone: Record<RenewalBucket, string> = {
  expiring: "text-warning",
  expired: "text-destructive",
  unknown: "text-subtle-foreground",
}

export function WarrantyReminders({ embedded = false }: { embedded?: boolean }) {
  const query = useQuery({
    queryKey: [...queryKeys.assetDevicesAll, "renewal-counts"],
    queryFn: ({ signal }) => renewals.counts(signal),
    refetchInterval: 60000,
  })
  return (
    <section
      aria-label="设备维保提醒"
      className={cn(
"flex flex-wrap items-center justify-between gap-2 px-3.5 py-2",
        embedded
          ? "border-t border-border bg-muted/35"
          :"rounded-xl border border-border bg-card shadow-[var(--shadow-card)]",
      )}
    >
      <h2 className="text-xs font-medium text-subtle-foreground">设备维保</h2>
      <div className="flex flex-wrap items-center gap-1.5">
        {(Object.keys(buckets) as RenewalBucket[]).map((k) => {
          const val = query.data?.data[k]
          const hasAlert = typeof val === "number" && val > 0
          return (
            <Link
              key={k}
              to={renewalUrl(k)}
              className={cn(
"inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs transition-colors hover:border-border-strong hover:text-foreground",
                hasAlert
                  ? "border-border bg-card text-foreground"
                  :"border-transparent bg-transparent text-muted-foreground hover:bg-card",
              )}
            >
              <span>{buckets[k]}</span>
              <strong
                className={cn(
"font-mono text-xs tabular-nums",
                  query.isError
                    ? "font-medium text-destructive"
                    : hasAlert
                      ? cn("font-semibold", bucketTone[k])
                      :"font-medium text-muted-foreground",
                )}
              >
                {query.isError ? "读取失败": (val ?? "—")}
              </strong>
            </Link>
          )
        })}
      </div>
    </section>
  )
}
