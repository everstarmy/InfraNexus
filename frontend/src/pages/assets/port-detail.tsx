import {TraceButton} from "../cabling/trace"
import { useAuth } from "@/stores/auth-context"
import { Link, useParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { Network } from "lucide-react"
import { PageHeader } from "@/components/common/page-header"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { formatDateTime } from "@/lib/format"
import { getErrorMessage } from "@/lib/api-error"
import { ledger, portStates, stateLabels } from "@/services/port-ledger"

export default function PortDetail() {
  const { can } = useAuth()
  const { id = "" } = useParams()
  const query = useQuery({
    queryKey: ["port-ledger", "detail", id],
    queryFn: async ({ signal }) => (await ledger.detail(id, signal)).data,
  })
  const port = query.data?.[0]
  return (
    <div className="space-y-4">
      <PageHeader
        icon={Network}
        title={port ? "端口详情 · " + port.port_name : "端口详情"}
        description="在位模块取自安装记录，各通道状态来自人工核对。未知状态不能作为可用或可接线的依据。"
        actions={
          <>
            {can("assets:cabling:read") && <TraceButton kind="device" id={id} />}
            {can("assets:cabling:read") && (
              <Link className="text-sm text-primary hover:underline" to={"/assets/cabling?view=connections&search="+encodeURIComponent(id)}>插拔记录</Link>
            )}
            {can("assets:devices:history") && (
              <Link
                className="text-sm text-primary hover:underline"
                to={"/assets/ports/history?search=" + encodeURIComponent(id)}
              >
                端口历史
              </Link>
            )}
            <Link className="text-sm text-primary hover:underline" to="/assets/ports">
              全部端口
            </Link>
          </>
        }
      />
      {query.isPending ? (
        <p role="status">正在读取端口…</p>
      ) : query.isError ? (
        <div role="alert">
          {getErrorMessage(query.error, "无法读取端口")}{" "}
          <Button variant="outline" onClick={() => query.refetch()}>
            重试
          </Button>
        </div>
      ) : (
        port && (
          <div className="grid grid-cols-12 gap-4">
            <section className="col-span-12 rounded-xl border bg-card p-4 text-sm">
              <h2 className="font-semibold">
                <Link
                  className="text-primary hover:underline"
                  to={"/assets/devices/" + port.device_id}
                >
                  {port.asset_code}
                </Link>{" "}
                · {port.model_name} · SN {port.serial_number}
              </h2>
              <p className="mt-2 text-muted-foreground">
                机柜 / 库位 · {port.location_path || "未登记"}
              </p>
              <p className="my-2">
                {port.slot_key || "机身固定口"} · {port.protocol} · {port.connector_type} ·{" "}
                {port.speed_bps / 1000000} Mbps · {query.data?.length} 条通道
              </p>
              <p className="break-all font-mono text-xs text-muted-foreground">
                端口 UUID · {port.port_id}
              </p>
            </section>
            {query.data?.map((r) => (
              <section
                key={r.termination_id}
                className="col-span-12 min-w-0 space-y-4 rounded-xl border bg-card p-4 lg:col-span-6"
              >
                <h2 className="font-semibold">
                  通道 {r.channel} · 编号 {r.number}{" "}
                  <span className="text-sm font-normal text-muted-foreground">
                    {" "}
                    / Index {r.port_index ?? "未知"}
                  </span>
                </h2>
                <dl className="grid grid-cols-12 gap-2">
                  {portStates.map(([key, label]) => (
                    <div
                      key={key}
                      className="col-span-6 space-y-1 rounded-md bg-muted/50 p-2 sm:col-span-3"
                    >
                      <dt className="text-xs text-muted-foreground">{label}</dt>
                      <dd>
                        <Badge variant={r[key] === "unknown" ? "outline" : "secondary"}>
                          {stateLabels[r[key]]}
                        </Badge>
                      </dd>
                    </div>
                  ))}
                </dl>
                <dl className="space-y-2 text-sm">
                  {[
                    ["WWPN", r.wwpn],
                    ["MAC", r.mac],
                    [
                      "在位模块 SN",
                      r.installed_module_sn || (r.module_item_id ? "待补录" : "未关联"),
                    ],
                    ["核对模块 SN", r.module_sn],
                    ["通道 UUID", r.termination_id],
                    ["核对来源", r.source],
                    ["核对时间", r.observed_at && formatDateTime(r.observed_at)],
                    ["记录版本", r.version ? "v" + r.version : "尚无记录"],
                  ].map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-4">
                      <dt className="shrink-0 text-muted-foreground">{k}</dt>
                      <dd className="break-all text-right font-mono">{v || "未知"}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        )
      )}
    </div>
  )
}
