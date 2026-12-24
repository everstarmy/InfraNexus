import { useNavigate } from "react-router-dom"
import { ArrowLeft, ShieldOff } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"

export default function ForbiddenPage({ description }: { description?: string }) {
  const navigate = useNavigate()
  return (
    <Empty className="min-h-[60vh] rounded-2xl border border-border bg-card shadow-[var(--shadow-card)]">
      <EmptyHeader>
        <EmptyMedia>
          <div className="flex size-14 items-center justify-center rounded-2xl border border-destructive/20 bg-destructive/10 text-destructive">
            <ShieldOff className="size-6"/>
          </div>
        </EmptyMedia>
        <EmptyTitle className="text-base font-semibold text-foreground">没有访问权限</EmptyTitle>
        <EmptyDescription>
          {description ?? "当前账号的角色未授予该页面的访问权限，如需开通请联系系统管理员。"}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" onClick={() => navigate("/", { replace: true })}>
          <ArrowLeft />
          返回首页
        </Button>
      </EmptyContent>
    </Empty>
  )
}
