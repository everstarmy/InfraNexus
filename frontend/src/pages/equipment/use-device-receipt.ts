import { useQuery } from "@tanstack/react-query"
import { receiptsService } from "@/services/receipts"
import { useAuth } from "@/stores/auth-context"
import type { Device } from "./equipment-data"

export function useDeviceReceipt(device: Device) {
  const { can } = useAuth()
  const { receipt_id, source_receipt_item_id } = device
  return useQuery({
    queryKey: ["receiving", "receipts", "item", receipt_id, source_receipt_item_id],
    enabled: Boolean(receipt_id && source_receipt_item_id && can("receipts:read")),
    queryFn: ({ signal }) => receiptsService.getItem(receipt_id, source_receipt_item_id, signal),
  })
}
