import { Link } from "react-router-dom"
import { Download, FileText } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { formatDateTime } from "@/lib/format"
import { hasProcurementRole, warrantyLabel } from "@/lib/procurement"
import { procurement, type DeviceContract } from "@/services/procurement"
import { useAuth } from "@/stores/auth-context"

export function DeviceContracts({ contracts }: { contracts?: DeviceContract[] }) {
  const { can, user } = useAuth()
  if (!contracts?.length) return null
  return (
    <section
      aria-label="关联合同"
      className="overflow-hidden rounded-xl border border-border bg-card shadow-[var(--shadow-card)]"
    >
      <div className="divide-y divide-border">
        {contracts.map((contract) => (
          <div
            key={contract.id}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-3.5 py-2 text-xs"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <FileText className="size-3.5 shrink-0 text-muted-foreground" />
              <strong className="font-medium text-foreground">
                {contract.category === "purchase"
                  ? contract.kind === "supplement"
                    ? "采购补充合同"
                    : "采购合同"
                  : "维保合同"}{" "}
                · {contract.number || "合同号未登记"}
              </strong>
              {contract.category === "purchase" && (
                <span className="font-mono text-muted-foreground">v{contract.revision}</span>
              )}
              <span className="font-mono text-muted-foreground tabular-nums">
                {formatDateTime(contract.created_at, "yyyy-MM-dd")}
              </span>
              {contract.current && (
                <Badge variant="secondary" className="h-4.5 px-1.5 text-[10px]">
                  当前维保依据
                </Badge>
              )}
            </div>

            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-subtle-foreground">
              <span>{warrantyLabel(contract.warranty)}</span>
              {contract.category === "maintenance" && can("work-orders:read") && (
                <Link
                  className="shrink-0 font-medium whitespace-nowrap text-primary hover:underline"
                  to={`/work-orders/${contract.source_id}`}
                >
                  查看登记工单
                </Link>
              )}
              {contract.category === "purchase" &&
                hasProcurementRole(user) &&
                can("arrival-orders:contract-read") && (
                  <a
                    className="inline-flex shrink-0 items-center gap-1 font-medium whitespace-nowrap text-primary hover:underline"
                    href={procurement.downloadUrl(contract.source_id, contract.id)}
                    download
                  >
                    <Download className="size-3" />
                    下载合同
                  </a>
                )}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
