import { useNavigate, useSearchParams } from "react-router-dom"
import { Cable } from "lucide-react"
import { PageHeader } from "@/components/common/page-header"
import { Button } from "@/components/ui/button"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useAuth } from "@/stores/auth-context"
import { Batch } from "./batch"
import { Labels } from "./labels"

export default function Bulk() {
  const [url, setURL] = useSearchParams()
  const navigate = useNavigate()
  const { can } = useAuth()
  const manage = can("assets:cabling:manage")
  const plan = can("work-orders:plan") && can("work-orders:change")
  const selected = url.get("mode")
  const mode =
    selected === "batch" && manage ? "batch" : selected === "wiring" && plan ? "wiring" : "labels"
  return (
    <div className="table-workspace flex min-w-0 flex-col gap-3">
      <PageHeader
        icon={Cable}
        title="批量线路作业"
        description="查找可用路径、核对现场标签或通过工作簿准备作业。"
        actions={
          <Button variant="outline" onClick={() => navigate("/assets/cabling")}>
            返回配线资源
          </Button>
        }
      />
      <Tabs value={mode} onValueChange={(value) => setURL({ view: "bulk", mode: String(value) })}>
        <TabsList>
          <TabsTrigger value="labels">查找与标签</TabsTrigger>
          {manage && <TabsTrigger value="batch">资源导入</TabsTrigger>}
          {plan && <TabsTrigger value="wiring">批量布线</TabsTrigger>}
        </TabsList>
      </Tabs>
      {mode === "labels" ? <Labels /> : <Batch key={mode} mode={mode} />}
    </div>
  )
}
