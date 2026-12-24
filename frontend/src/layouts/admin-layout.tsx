import { useRef } from "react"
import { Outlet, useNavigate } from "react-router-dom"
import { useQueryClient } from "@tanstack/react-query"
import { MotionConfig } from "motion/react"
import { SidebarProvider } from "@/components/ui/sidebar"
import { notify } from "@/lib/notify"
import { useAuth } from "@/stores/auth-context"
import { useMainScroll } from "@/routing/use-main-scroll"
import { UnsavedChangesProvider } from "@/hooks/use-unsaved-changes"
import { AppSidebar } from "./app-sidebar"
import { Header } from "./header"
import { PrimaryRail } from "./primary-rail"
import { SecondaryPanel } from "./secondary-panel"
import { SecondarySidebarProvider } from "./secondary-sidebar-context"

export function AdminLayout() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { logout } = useAuth()
  const mainRef = useRef<HTMLElement>(null)

  useMainScroll(mainRef)

  const handleLogout = async () => {
    try {
      await logout()
      queryClient.clear()
      navigate("/login", { replace: true })
    } catch (error) {
      notify.apiError(error, "退出失败，服务器尚未确认会话已撤销")
    }
  }

  return (
    <UnsavedChangesProvider>
      <MotionConfig reducedMotion="user">
        <SidebarProvider className="h-svh w-full overflow-hidden">
          <SecondarySidebarProvider>
            <div className="inds-shell-canvas flex h-svh w-full overflow-hidden">
              {/* Layer 1: Unified Mineral / Obsidian Primary Domain Rail */}
              <PrimaryRail />

              {/* Mobile Navigation Drawer */}
              <AppSidebar onLogout={handleLogout} />

              {/* Right Column: Seamless Topbar + Frameless Secondary + Elevated Workspace Paper */}
              <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                <Header onLogout={handleLogout} />

                <div className="flex min-h-0 flex-1 gap-2.5 overflow-hidden bg-transparent pt-0.5 pb-2.5 pl-2.5">
                  {/* Layer 2: Inset Secondary Context Panel */}
                  <SecondaryPanel />

                  {/* Main Scrollable Workspace (scrollbar sits flush at viewport edge) */}
                  <main
                    ref={mainRef}
                    className="inds-scroll flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto pr-2.5"
                  >
                    <div className="admin-page-content flex w-full min-w-0 flex-col gap-2.5">
                      <Outlet />
                    </div>
                  </main>
                </div>
              </div>
            </div>
          </SecondarySidebarProvider>
        </SidebarProvider>
      </MotionConfig>
    </UnsavedChangesProvider>
  )
}
