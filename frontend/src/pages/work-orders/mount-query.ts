import { useRef } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { getErrorStatus } from "@/lib/api-error"
import { queryKeys } from "@/lib/query-keys"
import { createIdempotencyKey } from "@/services/receiving-metadata"
import { mountsService, type WorkOrderCommand } from "@/services/work-orders"

export const mountQueries = {
  all: ["work-orders"] as const,
  taskTypes: () => ["work-orders", "task-types"] as const,
  workflows: () => ["work-orders", "workflows"] as const,
  workflowTemplates: (params: unknown) => ["work-orders", "workflow-templates", "list", params] as const,
  workflowTemplate: (id: string) => ["work-orders", "workflow-templates", "detail", id] as const,
  list: (params: unknown) => ["work-orders", "list", params] as const,
  detail: (id: string) => ["work-orders", "detail", id] as const,
  preview: (id: string) => ["work-orders", "preview", id] as const,
  options: (kind: string, params: unknown) => ["work-orders", "options", kind, params] as const,
  history: (id: string, page: number, size: number) =>
    ["work-orders", "history", id, page, size] as const,
  facts: (id: string, page: number, size: number) =>
    ["work-orders", "facts", id, page, size] as const,
  device: (id: string, kind: string, page: unknown) =>
    ["work-orders", "device", id, kind, page] as const,
}

type Command =
  | { id?: string; action: "create" | "update"; input: WorkOrderCommand }
  | {
      id: string
      action: "cancel-task" | "claim-task"
      taskId: string
      input: WorkOrderCommand
    }
  | {
      id: string
      action:
        | "submit"
        | "withdraw"
        | "approve"
        | "reject"
        | "renew"
        | "assign"
        | "start"
        | "execution"
        | "submit-acceptance"
        | "return"
        | "accept"
        | "cancel"
      input: WorkOrderCommand
    }

export function useMountCommand() {
  const client = useQueryClient()
  const pending = useRef<{ signature: string; key: string } | null>(null)
  return useMutation({
    retry: (count, error) => {
      const status = getErrorStatus(error)
      return count < 1 && (!status || status === 408)
    },
    mutationFn: async (cmd: Command) => {
      const signature = JSON.stringify(cmd)
      const key =
        pending.current?.signature === signature ? pending.current.key : createIdempotencyKey()
      pending.current = { signature, key }
      try {
        if (cmd.action === "create") return (await mountsService.create(cmd.input, key)).data
        if (!cmd.id) throw new Error("缺少工单 ID")
        if (cmd.action === "update")
          return (await mountsService.update(cmd.id, cmd.input, key)).data
        if (cmd.action === "cancel-task")
          return (await mountsService.cancelTask(cmd.id, cmd.taskId, cmd.input, key)).data
        if (cmd.action === "claim-task")
          return (await mountsService.claimTask(cmd.id, cmd.taskId, cmd.input, key)).data
        return (await mountsService.act(cmd.id, cmd.action, cmd.input, key)).data
      } catch (error) {
        const status = getErrorStatus(error)
        if (status && status < 500 && status !== 408) pending.current = null
        throw error
      }
    },
    onSuccess: async () => {
      pending.current = null
      void client.invalidateQueries({ queryKey: queryKeys.assetDevicesAll })
      void client.invalidateQueries({ queryKey: ["port-ledger"] })
      void client.invalidateQueries({ queryKey: ["asset-device-filter-options"] })
      void client.invalidateQueries({ queryKey: queryKeys.assetComponentsAll })
      void client.invalidateQueries({ queryKey: ["location-nodes", "units"] })
      void client.invalidateQueries({ queryKey: ["subnets", "addresses"] })
      void client.invalidateQueries({ queryKey: ["subnets", "allocation-history"] })
      await client.invalidateQueries({ queryKey: mountQueries.all })
    },
  })
}
