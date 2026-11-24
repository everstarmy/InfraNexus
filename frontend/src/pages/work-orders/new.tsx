import { useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { ArrowLeft } from "lucide-react"
import { PageHeader } from "@/components/common/page-header"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/stores/auth-context"
import { workOrderKinds, type MountPlanItem, type WorkOrderKind } from "@/services/work-orders"
import { MountDraftEditor } from "./draft-editor"

export default function NewMountOrderPage() {
  const navigate = useNavigate()
  const { can } = useAuth()
  const [params] = useSearchParams()
  const { state } = useLocation()
  const requested = params.get("kind") ?? "mount"
  const kind = Object.hasOwn(workOrderKinds, requested) ? (requested as WorkOrderKind) : "mount"
  const initialItems: MountPlanItem[] | undefined = Array.isArray(state?.initialItems)
    ? state.initialItems
    : undefined
  const returnTo =
    typeof state?.returnTo === "string" && state.returnTo.split("?")[0] === "/assets/servers"
      ? state.returnTo
      : "/work-orders"
  if (kind !== "mount" && !can("work-orders:change"))
    return <p role="alert">缺少办理服务器变更工单的权限</p>
  return (
    <div className="min-w-0 space-y-4">
      <PageHeader
        title={kind === "mount" ? "新建批量上架" : "新建" + workOrderKinds[kind] + "工单"}
        actions={
          <Button size="sm" variant="outline" onClick={() => navigate(returnTo)}>
            <ArrowLeft />
            {returnTo === "/work-orders" ? "返回工单列表" : "返回服务器列表"}
          </Button>
        }
      />
      {kind !== "mount" && !initialItems?.length ? (
        <Button variant="outline" onClick={() => navigate("/assets/servers")}>
          从服务器列表选择设备
        </Button>
      ) : (
        <MountDraftEditor
          initialKind={kind}
          initialItems={initialItems}
          canSubmit={false}
          onSaved={(order) =>
            navigate(can("work-orders:read") ? "/work-orders/" + order.id : "/work-orders")
          }
        />
      )}
    </div>
  )
}
