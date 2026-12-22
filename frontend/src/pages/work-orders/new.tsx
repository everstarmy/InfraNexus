import { ArrowLeft, ClipboardList } from "lucide-react"
import { useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { PageHeader } from "@/components/common/page-header"
import { Button } from "@/components/ui/button"
import type {
  MountDeviceOption,
  WorkOrderTaskInput,
  WorkOrderTaskType,
} from "@/services/work-orders"
import { useAuth } from "@/stores/auth-context"
import { MountDraftEditor } from "./draft-editor"
import { createBlankTask, taskPluginRegistry } from "./task-registry"

interface LocationState {
  initialTasks?: WorkOrderTaskInput[]
  deviceContext?: Record<string, MountDeviceOption>
  repairDevice?: string
  returnTo?: string
  cableEnd?: import("@/services/cabling").End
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
    rawType &&
    rawType in taskPluginRegistry &&
    (allowChanges || !taskPluginRegistry[rawType].requiresChange)
      ? rawType
      : "device.mount"

  const initialTasks = state.initialTasks?.length
    ? state.initialTasks
    : [createBlankTask(defaultType, 1)]
  const end = state.cableEnd
  if (defaultType === "cabling.change" && end && !state.initialTasks?.length) {
    initialTasks[0].payload = {
      operation: end.in_use ? "release" : end.connection_id ? "move" : "connect",
      end_id: end.id,
      expected_version: end.version,
      label: end.label,
      lane: end.in_use ? 1 : undefined,
    }
  }
  const backTo = state.returnTo || "/work-orders"

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <PageHeader
        title="新建设备工单"
        description="按波次组合上架、迁柜、改 IP、硬件配置、更新维保、下线、线路变更与人工检查任务，支持多维筛选快速定位服务器。"
        icon={ClipboardList}
        actions={
          <Button size="sm" variant="outline" onClick={() => navigate(backTo)}>
            <ArrowLeft data-icon="inline-start" />
            返回
          </Button>
        }
      />
      <MountDraftEditor
        initialRepairDevice={state.repairDevice}
        initialTasks={initialTasks}
        initialDeviceContext={state.deviceContext}
        canSubmit={can("work-orders:submit")}
        canChange={allowChanges}
        onSaved={(order) => navigate("/work-orders/" + order.id, { replace: true })}
      />
    </div>
  )
}
