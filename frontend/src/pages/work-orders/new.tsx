import { ArrowLeft, ClipboardList } from "lucide-react"
import { useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { PageHeader } from "@/components/common/page-header"
import { Button } from "@/components/ui/button"
import type { MountDeviceOption, WorkOrderTaskInput, WorkOrderTaskType } from "@/services/work-orders"
import { useAuth } from "@/stores/auth-context"
import { MountDraftEditor } from "./draft-editor"
import { createBlankTask, taskPluginRegistry } from "./task-registry"

interface LocationState {
  initialTasks?: WorkOrderTaskInput[]
  deviceContext?: Record<string, MountDeviceOption>
  returnTo?: string
}

export default function NewMountOrderPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const [params] = useSearchParams()
  const { can } = useAuth()
  const state = (location.state as LocationState | null) ?? {}
  const allowChanges = can("work-orders:change")
  const rawType = params.get("task_type") as WorkOrderTaskType | null
  const defaultType: WorkOrderTaskType =
    rawType && rawType in taskPluginRegistry && (allowChanges || !taskPluginRegistry[rawType].requiresChange)
      ? rawType
      : "device.mount"

  const initialTasks = state.initialTasks?.length
    ? state.initialTasks
    : [createBlankTask(defaultType, 1)]
  const backTo = state.returnTo || "/work-orders"

  return (
    <div className="min-w-0 space-y-4">
      <PageHeader
        title="新建设备工单"
        description="在同一工单内按波次组合上架、迁柜、改 IP、配置变更、更新维保、下线及人工检查任务"
        icon={ClipboardList}
        actions={
          <Button size="sm" variant="outline" onClick={() => navigate(backTo)}>
            <ArrowLeft />
            返回
          </Button>
        }
      />
      <MountDraftEditor
        initialTasks={initialTasks}
        initialDeviceContext={state.deviceContext}
        canSubmit={can("work-orders:submit")}
        canChange={allowChanges}
        onSaved={(order) => navigate("/work-orders/" + order.id, { replace: true })}
      />
    </div>
  )
}
