import { Link } from "react-router-dom"
import { Badge } from "@/components/ui/badge"
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card"
import { formatDateTime } from "@/lib/format"
import { hasProcurementRole, warrantyLabel } from "@/lib/procurement"
import { procurement, type DeviceContract } from "@/services/procurement"
import { useAuth } from "@/stores/auth-context"

export function DeviceContracts({ contracts }: { contracts?: DeviceContract[] }) {
  const { can, user } = useAuth()
  return (
    <Card>
      <CardHeader>
        <CardTitle>关联合同</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {!contracts?.length && <p>暂无关联合同</p>}
        {contracts?.map((contract) => (
          <div key={contract.id} className="grid grid-cols-12 gap-2 border-b pb-2">
            <div className="col-span-12 md:col-span-5">
              <strong>
                {contract.category === "purchase"
                  ? contract.kind === "supplement"
                    ? "采购补充合同"
                    : "采购合同"
                  : "维保合同"}{" "}
                · {contract.number || "合同号未登记"}
              </strong>
              {contract.category === "purchase" && ` · v${contract.revision}`}
              <span className="ml-2 text-muted-foreground">
                {formatDateTime(contract.created_at, "yyyy-MM-dd")}
              </span>
              {contract.current && (
                <Badge className="ml-2" variant="secondary">
                  当前维保依据
                </Badge>
              )}
            </div>
            <div className="col-span-12 md:col-span-5">{warrantyLabel(contract.warranty)}</div>
            <div className="col-span-12 md:col-span-2">
              {contract.category === "maintenance" && can("work-orders:read") && (
                <Link className="text-primary" to={`/work-orders/${contract.source_id}`}>
                  查看登记工单
                </Link>
              )}
              {contract.category === "purchase" &&
                hasProcurementRole(user) &&
                can("arrival-orders:contract-read") && (
                  <a
                    className="text-primary"
                    href={procurement.downloadUrl(contract.source_id, contract.id)}
                    download
                  >
                    下载合同
                  </a>
                )}
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}
