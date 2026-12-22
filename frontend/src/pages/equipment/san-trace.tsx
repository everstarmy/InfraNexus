import { Link, useLocation } from "react-router-dom"
import { ArrowRight, Cable } from "lucide-react"
import type { LogicalObject as Row } from "@/services/assets"
import { formatDateTime } from "@/lib/format"
import type { Device } from "./equipment-data"
import { endpointLabel, scopeName, tracePort } from "./san"
import { SANAction } from "./san-editor"

const names = (rows: Row[]) => rows.map((r) => r.name).join("、")

export function PortTrace({
  device,
  port,
  manual,
}: {
  device: Device
  port: Row
  manual: boolean
}) {
  const rows = manual ? device.san?.objects : device.observation?.logical_config
  const { paths, active, incomplete } = tracePort(port, rows ?? [])
  const { context, fid } = port
  return (
    <div className="min-w-0 space-y-2 text-xs wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2">
        <strong>{scopeName(port)}</strong>
        <span className="text-muted-foreground">
          {manual ? "手工登记" : device.observation?.source} ·{" "}
          {formatDateTime(manual ? device.san?.updated_at : device.observation?.sample_times?.configuration ?? device.observation?.observed_at)}
        </span>
        <span className="ml-auto">
          {active ? "Active Config · " + active.name : "Active Config 待确认"}
        </span>
        {manual && <SANAction device={device} row={port} label="编辑端口" />}
        {manual && (
          <SANAction
            device={device}
            initial={{ kind: "endpoint", context, fid, attributes: { port: port.name } }}
            label="登记对端"
          />
        )}
      </div>
      {incomplete && (
        <p className="text-muted-foreground">部分生效 Zone 缺少展开成员，访问范围待核对。</p>
      )}
      {!paths.length && (
        <p className="text-muted-foreground">未登记对端 WWPN，无法确认连接归属。</p>
      )}
      {paths.map(({ ep, aliases, defined, effective, peers }) => (
        <div key={ep.name} className="grid grid-cols-12 gap-3 rounded-lg border bg-background p-3">
          <div className="col-span-12 space-y-1.5 md:col-span-4">
            <div className="flex items-center justify-between gap-2 text-muted-foreground">
              <span>
                {ep.attributes?.role === "target"
                  ? "存储端"
                  : ep.attributes?.role === "initiator"
                    ? "主机端"
                    : "角色待确认"}{" "}
                · {ep.attributes?.login || "接入方式待确认"}
              </span>
              {manual && <SANAction device={device} row={ep} label="编辑对端" />}
            </div>
            <p className="text-sm font-semibold">{endpointLabel(ep)}</p>
            <p className="font-mono">{ep.name}</p>
            <p>Alias · {names(aliases) || "未匹配"}</p>
          </div>
          <div className="col-span-12 space-y-2 md:col-span-4 md:border-l md:pl-3">
            <p className="text-muted-foreground">分区成员</p>
            <p>定义 Zone · {names(defined) || "未匹配"}</p>
            <p className={effective.length ? "font-medium text-primary" : ""}>
              生效 Zone · {names(effective) || "未确认"}
            </p>
          </div>
          <div className="col-span-12 space-y-2 md:col-span-4 md:border-l md:pl-3">
            <p className="text-muted-foreground">
              {ep.attributes?.role === "target" ? "关联主机" : "关联存储"} · 按 WWPN 核对
            </p>
            {!peers.length && <p>暂无可核对的对端或映射</p>}
            {peers.map(({ peer, shared, volumes }) => (
              <div key={peer.name} className="space-y-1">
                <strong className="flex items-center gap-1">
                  <ArrowRight className="size-3 shrink-0" />
                  {endpointLabel(peer)}
                </strong>
                <p className="font-mono">{peer.name}</p>
                <p>{shared.length ? "共同生效 Zone · " + names(shared) : "生效分区待核对"}</p>
                <p>{volumes.length ? "已登记映射 · " + names(volumes) : "存储映射待确认"}</p>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

export function PortLedger({
  device,
  address,
  records,
  index,
}: {
  device: Device
  address: string
  records: Row[]
  index?: number
}) {
  const { search } = useLocation()
  const manual = device.san?.objects ?? []
  return (
    <div className="col-span-12 space-y-2 border-t pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <Cable className="size-4 text-primary" />
        <h3 className="mr-auto font-semibold">端口 {address} · 连接与分区</h3>
        {!records.some((r) => manual.includes(r)) && (
          <SANAction
            device={device}
            initial={{
              kind: "port",
              name: address,
              attributes: index == null ? {} : { index: String(index) },
            }}
            label="登记端口"
          />
        )}
        <Link to={{ search, hash: "#logical" }} className="text-primary hover:underline">
          查看逻辑配置 →
        </Link>
      </div>
      {records.map((record, i) => (
        <PortTrace device={device} key={i} port={record} manual={manual.includes(record)} />
      ))}
      <p className="text-muted-foreground">
        {!records.length ? "暂无端口记录。" : "分区和映射记录无法证明实时 I/O 连通性。"}
      </p>
    </div>
  )
}
