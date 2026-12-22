import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/stores/auth-context";
import { getErrorMessage } from "@/lib/api-error";
import { notify } from "@/lib/notify";
import {
  notificationsService,
  type NotificationDTO,
  type NotificationStreamEvent,
} from "@/services/notifications";
import { mountsService } from "@/services/work-orders";

export type NotificationTone = "info" | "success" | "warning" | "error";

export interface AppNotification {
  id: string;
  title: string;
  description: string;
  tone: NotificationTone;
  time: number;
  read: boolean;
  source?: "persistent" | "ldap";
  category?: string;
  eventType?: string;
  resourceType?: string;
  resourceId?: string | null;
  actionUrl?: string;
  actionRequired?: boolean;
  actionState?: string;
  payload?: Record<string, unknown>;
  taskId?: string;
  progress?: number;
}

type StreamStatus = "connecting" | "online" | "offline";

interface NotificationsContextType {
  items: AppNotification[];
  unread: number;
  status: StreamStatus;
  approvingId: string | null;
  desktopPermission: NotificationPermission | "unsupported";
  soundEnabled: boolean;
  soundReady: boolean;
  requestDesktopNotifications: () => Promise<void>;
  toggleNotificationSound: () => Promise<void>;
  markRead: (id: string) => void;
  markAllRead: () => void;
  approveFromNotification: (notification: AppNotification) => Promise<boolean>;
  clear: () => void;
  retry: () => void;
}

const NotificationsContext =
  React.createContext<NotificationsContextType | null>(null);

const STREAM_URL = `${import.meta.env.VITE_API_BASE_URL || "/api/v1"}/sse/notifications`;

interface SyncEvent {
  task_id?: string;
  mode?: string;
  trigger?: string;
  status?: string;
  stage?: string;
  phase?: string;
  completed?: number;
  processed?: number;
  total?: number;
  created?: number;
  updated?: number;
  disabled?: number;
  failed?: number;
  message_code?: string;
}

function toneForEvent(eventType: string): NotificationTone {
  if (eventType === "work_order.rejected" || eventType === "work_order.returned") {
    return "warning";
  }
  if (
    eventType === "work_order.approved" ||
    eventType === "work_order.completed"
  ) {
    return "success";
  }
  return "info";
}

function dtoToAppNotification(dto: NotificationDTO): AppNotification {
  const parsedTime = Date.parse(dto.created_at);
  return {
    id: dto.id,
    title: dto.title,
    description: dto.body || dto.title,
    tone: toneForEvent(dto.event_type),
    time: Number.isNaN(parsedTime) ? Date.now() : parsedTime,
    read: Boolean(dto.read_at),
    source: "persistent",
    category: dto.category,
    eventType: dto.event_type,
    resourceType: dto.resource_type,
    resourceId: dto.resource_id,
    actionUrl: dto.action_url,
    actionRequired: dto.action_required,
    actionState: dto.action_state,
    payload: dto.payload,
  };
}

export function NotificationsProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, can } = useAuth();
  const userId = user?.id ?? null;
  const canStreamLDAP = Boolean(userId && can("api:GET:/api/v1/ldap/sync-logs"));
  const queryClient = useQueryClient();
  const [items, setItems] = React.useState<AppNotification[]>([]);
  const [status, setStatus] = React.useState<StreamStatus>("offline");
  const [approvingId, setApprovingId] = React.useState<string | null>(null);
  const [desktopPermission, setDesktopPermission] = React.useState<
    NotificationPermission | "unsupported"
  >(() =>
    typeof window !== "undefined" && "Notification" in window
      ? window.Notification.permission
      : "unsupported",
  );
  const [soundEnabled, setSoundEnabled] = React.useState(() => {
    try {
      return (
        window.localStorage.getItem("infranexus:notification-sound") ===
        "enabled"
      );
    } catch {
      return false;
    }
  });
  const [soundReady, setSoundReady] = React.useState(false);
  const identityRef = React.useRef(userId);
  const identityGenerationRef = React.useRef(0);
  const retryNowRef = React.useRef<(() => void) | null>(null);
  const soundEnabledRef = React.useRef(soundEnabled);
  const audioContextRef = React.useRef<AudioContext | null>(null);
  identityRef.current = userId;
  soundEnabledRef.current = soundEnabled;

  const announce = React.useCallback(
    (
      notification: Pick<AppNotification, "title" | "description" | "taskId">,
    ) => {
      if (typeof window === "undefined") return;
      if (
        "Notification" in window &&
        window.Notification.permission === "granted"
      ) {
        try {
          new window.Notification(notification.title, {
            body: notification.description,
            tag: notification.taskId,
          });
        } catch {
          // Desktop notifications can be unavailable in private or restricted browser contexts.
        }
      }
      const audio = audioContextRef.current;
      if (!soundEnabledRef.current || !audio || audio.state !== "running")
        return;
      try {
        const oscillator = audio.createOscillator();
        const volume = audio.createGain();
        oscillator.type = "sine";
        oscillator.frequency.setValueAtTime(740, audio.currentTime);
        volume.gain.setValueAtTime(0.0001, audio.currentTime);
        volume.gain.exponentialRampToValueAtTime(
          0.035,
          audio.currentTime + 0.015,
        );
        volume.gain.exponentialRampToValueAtTime(
          0.0001,
          audio.currentTime + 0.12,
        );
        oscillator.connect(volume);
        volume.connect(audio.destination);
        oscillator.start();
        oscillator.stop(audio.currentTime + 0.13);
      } catch {
        // Audio feedback is optional; notification delivery must not depend on it.
      }
    },
    [],
  );

  const requestDesktopNotifications = React.useCallback(async () => {
    if (typeof window === "undefined" || !("Notification" in window)) {
      setDesktopPermission("unsupported");
      return;
    }
    try {
      setDesktopPermission(await window.Notification.requestPermission());
    } catch {
      setDesktopPermission(window.Notification.permission);
    }
  }, []);

  const toggleNotificationSound = React.useCallback(async () => {
    if (typeof window === "undefined" || !("AudioContext" in window)) return;
    if (soundEnabledRef.current && soundReady) {
      soundEnabledRef.current = false;
      setSoundEnabled(false);
      setSoundReady(false);
      try {
        window.localStorage.removeItem("infranexus:notification-sound");
      } catch {
        /* Preference storage is optional. */
      }
      return;
    }
    try {
      const audio = audioContextRef.current ?? new window.AudioContext();
      audioContextRef.current = audio;
      await audio.resume();
      soundEnabledRef.current = true;
      setSoundEnabled(true);
      setSoundReady(true);
      try {
        window.localStorage.setItem("infranexus:notification-sound", "enabled");
      } catch {
        /* Preference storage is optional. */
      }
    } catch {
      soundEnabledRef.current = false;
      setSoundEnabled(false);
      setSoundReady(false);
    }
  }, [soundReady]);

  const push = React.useCallback(
    (n: Omit<AppNotification, "id" | "time" | "read">) => {
      announce(n);
      setItems((prev) =>
        [
          { ...n, id: crypto.randomUUID(), time: Date.now(), read: false },
          ...prev,
        ].slice(0, 50),
      );
    },
    [announce],
  );

  React.useEffect(() => {
    setItems([]);
    if (!userId) {
      setStatus("offline");
      return;
    }
    const ownerId = userId;
    const ownerGeneration = ++identityGenerationRef.current;
    const isCurrentIdentity = () =>
      identityRef.current === ownerId &&
      identityGenerationRef.current === ownerGeneration;
    let ldapSource: EventSource | null = null;
    let notifSource: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryAttempt = 0;
    let lastEventId = "";
    let connectionDropped = false;
    let disposed = false;
    let stableTimer: ReturnType<typeof setTimeout> | undefined;
    const seenIDs = new Set<string>();
    const seenIDOrder: string[] = [];
    const lastProgressUpdate = new Map<string, number>();
    const abortCtrl = new AbortController();

    const invalidateWorkspace = () => {
      for (const queryKey of [
        ["ldap"],
        ["users"],
        ["departments"],
        ["options"],
        ["dashboard"],
      ]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    };

    const acceptEvent = (event: Event, resetCursor = false) => {
      const id = (event as MessageEvent).lastEventId;
      if (!id) return true;
      if (!/^\d+-\d+$/.test(id) || seenIDs.has(id)) return false;
      if (!resetCursor && lastEventId) {
        const [time, sequence] = id.split("-").map(BigInt);
        const [lastTime, lastSequence] = lastEventId.split("-").map(BigInt);
        if (time < lastTime || (time === lastTime && sequence <= lastSequence))
          return false;
      }
      lastEventId = id;
      seenIDs.add(id);
      seenIDOrder.push(id);
      if (seenIDOrder.length > 2_048) {
        const oldest = seenIDOrder.shift();
        if (oldest) seenIDs.delete(oldest);
      }
      return true;
    };

    // Subscribe before reading so a write between the snapshot and the
    // handshake cannot get lost. The inbox stream has no replay cursor.
    let snapshotVersion = 0;
    const syncInbox = async () => {
      const version = ++snapshotVersion;
      try {
        const res = await notificationsService.list(
          { page: 1, page_size: 50 },
          abortCtrl.signal,
        );
        if (!isCurrentIdentity() || disposed || version !== snapshotVersion) return;
        const snapshot = (res.data?.items ?? []).map(dtoToAppNotification);
        setItems((prev) => {
          const merged = new Map(prev.map((item) => [item.id, item]));
          for (const item of snapshot) {
            const current = merged.get(item.id);
            if (current?.read) item.read = true;
            if (current?.actionState === "resolved") item.actionState = "resolved";
            merged.set(item.id, item);
          }
          return [...merged.values()].sort((a, b) => b.time - a.time).slice(0, 50);
        });
      } catch {
        // Keep the last known inbox and live events if the snapshot fails.
      }
    };
    // A blocked SSE connection must not prevent reading persisted messages.
    const inboxFallback = setTimeout(() => void syncInbox(), 2000);

    // 2. Connect universal persistent notifications stream.
    const connectNotifStream = () => {
      if (!isCurrentIdentity() || disposed) return;
      const streamUrl = new URL(
        notificationsService.streamUrl,
        window.location.href,
      );
      const ns = new EventSource(streamUrl.toString(), {
        withCredentials: true,
      });
      notifSource = ns;
      ns.addEventListener("connected", () => {
        if (!isCurrentIdentity() || notifSource !== ns) return;
        clearTimeout(inboxFallback);
        void syncInbox();
        if (!canStreamLDAP) setStatus("online");
      });
      ns.addEventListener("notification", (event) => {
        if (!isCurrentIdentity() || notifSource !== ns) return;
        try {
          const ev = JSON.parse(
            (event as MessageEvent).data,
          ) as NotificationStreamEvent;
          if (!ev.notification) return;
          const mapped = dtoToAppNotification(ev.notification);
          announce(mapped);
          setItems((prev) => {
            const withoutDup = prev.filter((it) => it.id !== mapped.id);
            return [mapped, ...withoutDup].slice(0, 50);
          });
          notify.info(mapped.title, mapped.description);
          void queryClient.invalidateQueries({ queryKey: ["work-orders"] });
        } catch {
          // Ignore malformed event payloads.
        }
      });
      ns.addEventListener("notification.resolved", (event) => {
        if (!isCurrentIdentity() || notifSource !== ns) return;
        try {
          const ev = JSON.parse(
            (event as MessageEvent).data,
          ) as NotificationStreamEvent;
          if (!ev.resource_id) return;
          setItems((prev) =>
            prev.map((it) =>
              it.resourceType === (ev.resource_type || "work_order") &&
              it.resourceId === ev.resource_id &&
              it.actionRequired
                ? { ...it, actionState: "resolved", read: true }
                : it,
            ),
          );
          void queryClient.invalidateQueries({ queryKey: ["work-orders"] });
        } catch {
          // Ignore malformed event payloads.
        }
      });
      ns.addEventListener("auth.expired", () => {
        if (!isCurrentIdentity() || notifSource !== ns) return;
        ns.close();
        notifSource = null;
        clearTimeout(inboxFallback);
        snapshotVersion++;
        if (!canStreamLDAP) setStatus("offline");
      });
      ns.onerror = () => {
        if (!canStreamLDAP && isCurrentIdentity() && notifSource === ns) {
          setStatus("connecting");
        }
      };
    };
    connectNotifStream();

    setStatus("connecting");
    const parse = (event: MessageEvent) => {
      try {
        return JSON.parse(event.data) as SyncEvent;
      } catch {
        return undefined;
      }
    };

    const connectLDAP = () => {
      if (!canStreamLDAP || !isCurrentIdentity() || disposed) return;
      const url = new URL(STREAM_URL, window.location.href);
      if (lastEventId) url.searchParams.set("lastEventId", lastEventId);
      const activeSource = new EventSource(url.toString(), {
        withCredentials: true,
      });
      ldapSource = activeSource;
      activeSource.addEventListener("connected", (event) => {
        if (!isCurrentIdentity() || ldapSource !== activeSource) return;
        const cursor = (event as MessageEvent).lastEventId;
        if (/^\d+-\d+$/.test(cursor)) lastEventId = cursor;
        if (stableTimer) clearTimeout(stableTimer);
        stableTimer = setTimeout(() => {
          if (
            isCurrentIdentity() &&
            ldapSource === activeSource &&
            activeSource.readyState === EventSource.OPEN
          )
            retryAttempt = 0;
        }, 30_000);
        if (connectionDropped) {
          push({
            source: "ldap",
            title: "实时通道已恢复",
            description: "后台事件连接已恢复，工作台正在保持实时更新。",
            tone: "success",
          });
          connectionDropped = false;
        }
        setStatus("online");
      });
      activeSource.addEventListener("snapshot.required", (event) => {
        if (!isCurrentIdentity() || ldapSource !== activeSource) return;
        if (!parse(event as MessageEvent) || !acceptEvent(event, true)) return;
        invalidateWorkspace();
        push({
          source: "ldap",
          title: "实时数据已重新校准",
          description: "连接期间有事件未送达，已刷新工作台数据。",
          tone: "info",
        });
      });
      activeSource.addEventListener("auth.expired", () => {
        if (!isCurrentIdentity() || ldapSource !== activeSource) return;
        activeSource.close();
        ldapSource = null;
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = undefined;
        if (stableTimer) clearTimeout(stableTimer);
        stableTimer = undefined;
        setStatus("offline");
      });
      activeSource.addEventListener("ldap.sync.started", (event) => {
        if (!isCurrentIdentity() || ldapSource !== activeSource) return;
        const data = parse(event as MessageEvent);
        if (!data || !acceptEvent(event)) return;
        push({
          source: "ldap",
          title: "目录同步已开始",
          description: `${data.mode === "incremental" ? "增量" : "全量"}同步（${data.trigger === "schedule" ? "定时触发" : "手动触发"}），正在读取目录并生成计划…`,
          tone: "info",
          taskId: data.task_id,
        });
      });
      activeSource.addEventListener("ldap.sync.progress", (event) => {
        if (!isCurrentIdentity() || ldapSource !== activeSource) return;
        const data = parse(event as MessageEvent);
        if (!data?.task_id || !acceptEvent(event)) return;
        const now = Date.now();
        const previousUpdate = lastProgressUpdate.get(data.task_id);
        if (previousUpdate !== undefined && now - previousUpdate < 250) return;
        lastProgressUpdate.set(data.task_id, now);
        if (lastProgressUpdate.size > 128) {
          const oldestTask = lastProgressUpdate.keys().next().value;
          if (oldestTask) lastProgressUpdate.delete(oldestTask);
        }
        const processed = data.processed ?? data.completed ?? 0;
        const progress = data.total
          ? Math.min(100, Math.floor((processed / data.total) * 100))
          : undefined;
        const stage =
          data.phase === "finalizing" || data.stage === "completed"
            ? "同步收尾中"
            : data.phase === "preparing"
              ? "正在准备任务"
              : data.phase === "planning"
                ? "正在校验计划"
                : "正在应用变更";
        setItems((prev) =>
          prev.map((item) =>
            item.taskId === data.task_id
              ? {
                  ...item,
                  progress,
                  description:
                    progress === undefined
                      ? stage
                      : `${stage} · ${processed} / ${data.total}（${progress}%）`,
                }
              : item,
          ),
        );
        void queryClient.invalidateQueries({ queryKey: ["ldap"] });
      });
      activeSource.addEventListener("ldap.sync.finished", (event) => {
        if (!isCurrentIdentity() || ldapSource !== activeSource) return;
        const data = parse(event as MessageEvent);
        if (!data || !acceptEvent(event)) return;
        const summary = `新增 ${data.created ?? 0} · 更新 ${data.updated ?? 0} · 停用 ${data.disabled ?? 0} · 失败 ${data.failed ?? 0}`;
        const tone: NotificationTone =
          data.status === "success"
            ? "success"
            : data.status === "partial"
              ? "warning"
              : "error";
        const title =
          data.status === "failed" ? "目录同步失败" : "目录同步完成";
        const description =
          data.status === "failed" && data.message_code
            ? `${summary} · 错误代码 ${data.message_code}`
            : summary;
        const finishedNotification: Omit<
          AppNotification,
          "id" | "time" | "read"
        > = {
          source: "ldap",
          title,
          description,
          tone,
          taskId: data.task_id,
          progress: 100,
        };
        announce(finishedNotification);
        setItems((prev) => {
          const existing = data.task_id
            ? prev.find((item) => item.taskId === data.task_id)
            : undefined;
          if (!existing)
            return [
              {
                ...finishedNotification,
                id: crypto.randomUUID(),
                time: Date.now(),
                read: false,
              },
              ...prev,
            ].slice(0, 50);
          return prev.map((item) =>
            data.task_id && item.taskId === data.task_id
              ? {
                  ...item,
                  ...finishedNotification,
                  time: Date.now(),
                  read: false,
                }
              : item,
          );
        });
        if (tone === "error") notify.error(title, description);
        else if (tone === "warning") notify.warning(title, summary);
        else notify.success(title, summary);
        invalidateWorkspace();
      });
      activeSource.onopen = () => {
        if (isCurrentIdentity() && ldapSource === activeSource)
          setStatus("connecting");
      };
      activeSource.onerror = () => {
        if (!isCurrentIdentity() || ldapSource !== activeSource) return;
        if (stableTimer) clearTimeout(stableTimer);
        stableTimer = undefined;
        connectionDropped = true;
        activeSource.close();
        if (ldapSource === activeSource) ldapSource = null;
        if (retryTimer) clearTimeout(retryTimer);
        if (retryAttempt >= 8) {
          setStatus("offline");
          retryTimer = undefined;
          return;
        }
        setStatus("connecting");
        const ceiling = Math.min(30_000, 500 * 2 ** Math.min(retryAttempt, 6));
        const delay = Math.round(ceiling * (0.8 + Math.random() * 0.4));
        retryAttempt += 1;
        retryTimer = setTimeout(() => {
          retryTimer = undefined;
          connectLDAP();
        }, delay);
      };
    };

    const retryNow = () => {
      if (!isCurrentIdentity() || disposed) return;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = undefined;
      if (stableTimer) clearTimeout(stableTimer);
      stableTimer = undefined;
      notifSource?.close();
      notifSource = null;
      connectNotifStream();
      ldapSource?.close();
      ldapSource = null;
      if (canStreamLDAP) {
        retryAttempt = 0;
        connectionDropped = true;
        setStatus("connecting");
        connectLDAP();
      }
    };
    retryNowRef.current = retryNow;
    if (canStreamLDAP) {
      connectLDAP();
    }
    return () => {
      disposed = true;
      clearTimeout(inboxFallback);
      abortCtrl.abort();
      if (retryTimer) clearTimeout(retryTimer);
      if (stableTimer) clearTimeout(stableTimer);
      if (retryNowRef.current === retryNow) retryNowRef.current = null;
      ldapSource?.close();
      notifSource?.close();
    };
  }, [userId, canStreamLDAP, push, announce, queryClient]);

  const markRead = React.useCallback((id: string) => {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id === id) {
          if (item.source === "persistent" && !item.read) {
            void notificationsService.markRead(id).catch(() => {});
          }
          return { ...item, read: true };
        }
        return item;
      }),
    );
  }, []);

  const markAllRead = React.useCallback(() => {
    setItems((prev) => {
      if (prev.some((n) => n.source === "persistent" && !n.read)) {
        void notificationsService.markAllRead().catch(() => {});
      }
      return prev.map((n) => ({ ...n, read: true }));
    });
  }, []);

  const approveFromNotification = React.useCallback(
    async (notification: AppNotification): Promise<boolean> => {
      const orderId =
        (typeof notification.payload?.order_id === "string" &&
          notification.payload.order_id) ||
        notification.resourceId;
      if (!orderId) return false;
      const versionVal = notification.payload?.order_version;
      const expectedVersion =
        typeof versionVal === "number" && versionVal > 0
          ? versionVal
          : undefined;
      setApprovingId(notification.id);
      try {
        await mountsService.act(orderId, "approve", {
          ...(expectedVersion ? { expected_version: expectedVersion } : {}),
          reason: "通知中心一键批准",
        });
        if (notification.source === "persistent" && !notification.read) {
          void notificationsService.markRead(notification.id).catch(() => {});
        }
        setItems((prev) =>
          prev.map((item) =>
            item.id === notification.id ||
            (item.resourceType === "work_order" &&
              item.resourceId === orderId &&
              item.actionRequired)
              ? { ...item, actionState: "resolved", read: true }
              : item,
          ),
        );
        notify.success("已一键批准并进入执行");
        void queryClient.invalidateQueries({ queryKey: ["work-orders"] });
        return true;
      } catch (cause) {
        notify.error(getErrorMessage(cause, "一键批准失败"));
        return false;
      } finally {
        setApprovingId((cur) => (cur === notification.id ? null : cur));
      }
    },
    [queryClient],
  );

  const retry = React.useCallback(() => retryNowRef.current?.(), []);

  const value = React.useMemo<NotificationsContextType>(
    () => ({
      items,
      unread: items.filter((n) => !n.read).length,
      status,
      approvingId,
      desktopPermission,
      soundEnabled,
      soundReady,
      requestDesktopNotifications,
      toggleNotificationSound,
      markRead,
      markAllRead,
      approveFromNotification,
      clear: () => setItems([]),
      retry,
    }),
    [
      items,
      status,
      approvingId,
      desktopPermission,
      soundEnabled,
      soundReady,
      requestDesktopNotifications,
      toggleNotificationSound,
      markRead,
      markAllRead,
      approveFromNotification,
      retry,
    ],
  );

  return (
    <NotificationsContext.Provider value={value}>
      {children}
    </NotificationsContext.Provider>
  );
}

export function useNotifications() {
  const ctx = React.useContext(NotificationsContext);
  if (!ctx)
    throw new Error(
      "useNotifications must be used within NotificationsProvider",
    );
  return ctx;
}
