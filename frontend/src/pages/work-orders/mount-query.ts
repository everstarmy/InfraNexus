import { useRef } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { getErrorStatus } from "@/lib/api-error"
import { queryKeys } from "@/lib/query-keys"
import { createIdempotencyKey } from "@/services/receiving-metadata"
import { mountsService, type MountAction, type MountChange } from "@/services/work-orders"

export const mountQueries = {
  all: ["work-orders"] as const,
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

type Command = { id?: string; action: MountAction | "create" | "update"; input: MountChange }

export function useMountCommand() {
  const client = useQueryClient()
  const pending = useRef<{ signature: string; key: string } | null>(null)
  return useMutation({
    retry: (count, error) => {
      const status = getErrorStatus(error)
      return count < 1 && (!status || status === 408)
    },
    mutationFn: async ({ id, action, input }: Command) => {
      const signature = JSON.stringify([id, action, input])
      const key =
        pending.current?.signature === signature ? pending.current.key : createIdempotencyKey()
      pending.current = { signature, key }
      try {
        if (action === "create") return (await mountsService.create(input, key)).data
        if (!id) throw new Error("缺少工单 ID")
        if (action === "update") return (await mountsService.update(id, input, key)).data
        return (await mountsService.act(id, action, input, key)).data
      } catch (error) {
        const status = getErrorStatus(error)
        if (status && status < 500 && status !== 408) pending.current = null
        throw error
      }
    },
    onSuccess: async () => {
      pending.current = null
      void client.invalidateQueries({ queryKey: queryKeys.assetDevicesAll })
      void client.invalidateQueries({ queryKey: ["asset-device-filter-options"] })
      void client.invalidateQueries({ queryKey: queryKeys.assetComponentsAll })
      void client.invalidateQueries({ queryKey: ["location-nodes", "units"] })
      void client.invalidateQueries({ queryKey: ["subnets", "addresses"] })
      void client.invalidateQueries({ queryKey: ["subnets", "allocation-history"] })
      await client.invalidateQueries({ queryKey: mountQueries.all })
    },
  })
}
