import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { buckets, renewals, renewalUrl, type RenewalBucket } from "@/services/warranty-renewals"
import { queryKeys } from "@/lib/query-keys"
export function WarrantyReminders() {
  const query = useQuery({
    queryKey: [...queryKeys.assetDevicesAll, "renewal-counts"],
    queryFn: ({ signal }) => renewals.counts(signal),
    refetchInterval: 60000,
  })
  return (
    <section aria-label="设备维保提醒" className="grid grid-cols-12 gap-3">
      <h2 className="col-span-12 font-medium">设备维保提醒</h2>
      {(Object.keys(buckets) as RenewalBucket[]).map((k) => (
        <Link
          className="col-span-12 rounded-lg border bg-card p-3 hover:border-primary sm:col-span-4"
          key={k}
          to={renewalUrl(k)}
        >
          {buckets[k]}
          <strong className="mt-1 block text-xl tabular-nums">
            {query.isError ? "读取失败" : (query.data?.data[k] ?? "加载中")}
          </strong>
        </Link>
      ))}
    </section>
  )
}
