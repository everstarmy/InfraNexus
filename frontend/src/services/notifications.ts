import { api } from "./api"
import type { Envelope, PageData } from "./types"

export interface NotificationDTO {
  id: string
  recipient_id: string
  category: string
  event_type: string
  title: string
  body: string
  resource_type: string
  resource_id?: string | null
  action_url: string
  payload: Record<string, unknown>
  action_required: boolean
  action_state: "" | "pending" | "resolved"
  read_at?: string | null
  created_at: string
}

export interface NotificationListResult {
  items: NotificationDTO[]
  total: number
  unread_count: number
  page: number
  page_size: number
}

export interface NotificationStreamEvent {
  event: string
  notification?: NotificationDTO
  resource_type?: string
  resource_id?: string | null
}

export const notificationsService = {
  streamUrl: `${import.meta.env.VITE_API_BASE_URL || "/api/v1"}/notifications/stream`,
  list: (
    params?: { page?: number; page_size?: number; unread_only?: boolean },
    signal?: AbortSignal,
  ) =>
    api.get("/notifications", { params, signal }) as Promise<
      Envelope<NotificationListResult>
    >,
  markRead: (id: string) =>
    api.patch(`/notifications/${id}/read`) as Promise<
      Envelope<{ updated: boolean }>
    >,
  markAllRead: () =>
    api.post("/notifications/read-all") as Promise<Envelope<{ updated: boolean }>>,
}
