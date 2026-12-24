import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { AssetLocationPicker } from "@/components/receiving/asset-location-picker"
import type { AssetLocation } from "@/services/receiving-metadata"
import type { WorkPartCatalog, WorkPartChange } from "@/services/work-orders"

const coverageLabels = { active: "在保", expired: "已过保", pending: "待生效", unknown: "待核实" }

interface Props {
  catalog?: WorkPartCatalog
  otherParts: Set<string>
  initial: WorkPartChange[]
  destination?: AssetLocation
  apply: (parts: WorkPartChange[], destination?: AssetLocation) => void
}

export function WarrantyRepairFields({ catalog, otherParts, initial, destination, apply }: Props) {
  const original = initial.find((ch) => ch.repair)
  const [failedId, setFailed] = useState(original?.part_id ?? "")
  const [source, setSource] = useState(original?.repair?.source ?? "vendor")
  const [vendorOverride, setVendor] = useState(original?.repair?.vendor)
  const warranty = catalog?.warranty
  const vendor = vendorOverride ?? warranty?.provider ?? ""
  const [fault, setFault] = useState(original?.repair?.fault ?? "")
  const [serial, setSerial] = useState(original?.repair?.serial ?? "")
  const [stockId, setStock] = useState(original?.repair?.stock_part_id ?? "")
  const [disposition, setDisposition] = useState(original?.repair?.disposition ?? "quarantined")
  const [location, setLocation] = useState(destination)
  const installed = catalog?.installed_parts.filter((p) => !otherParts.has(p.id)) ?? []
  const failed = installed.find((p) => p.id === failedId)
  const stock =
    catalog?.compatible_models
      .find((m) => m.part_model_revision_id === failed?.part_model_revision_id)
      ?.stock_parts.filter((p) => !otherParts.has(p.id)) ?? []
  const spare = stock.find((p) => p.id === stockId)
  const ready =
    failed &&
    vendor.trim() &&
    fault.trim() &&
    (disposition === "vendor" || location?.warehouse_id) &&
    (source === "vendor" ? /^[!-~]{1,128}$/.test(serial.trim()) : spare)
  return (
    <div className="grid gap-3 overflow-y-auto text-sm">
      <p>
        报修维保 · {coverageLabels[catalog?.coverage?.status ?? "unknown"]} · 合同{" "}
        {warranty?.contract_no || "未登记"} · SLA {warranty?.sla || "未登记"}
      </p>
      <label>
        故障件
        <Select
          value={failedId || "__empty__"}
          items={[
            { value: "__empty__", label: "选择在位组件" },
            ...installed.map((p) => ({
              value: p.id,
              label: `${p.model_name} · ${p.serial_number || p.internal_code} ${p.slot_key ?? ""}`.trim(),
            })),
          ]}
          onValueChange={(next) => {
            setFailed(!next || next === "__empty__" ? "" : next)
            setStock("")
          }}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__empty__">选择在位组件</SelectItem>
            {installed.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.model_name} · {p.serial_number || p.internal_code} {p.slot_key}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>
      {failed && ["hba", "nic", "controller", "optical_module"].includes(failed.kind) && (
        <p className="rounded-md border bg-muted/50 p-3 text-xs text-muted-foreground">
          {failed.kind === "optical_module"
            ? "换光模块保留原端口和通道。只有安装位置能唯一对应插口时，才会关联新模块。"
            : "验收时旧端口转入历史。新件按已发布模板和槽位生成独立端口，需重新核对 WWPN 与 MAC。"}
          {!failed.slot_key && " 原件未登记槽位，请核对安装记录。"}
        </p>
      )}
      <label>
        故障现象
        <Input value={fault} maxLength={1024} onChange={(e) => setFault(e.target.value)} />
      </label>
      <label>
        维保厂商
        <Input value={vendor} maxLength={128} onChange={(e) => setVendor(e.target.value)} />
      </label>
      <label>
        供件方式
        <Select
          value={source}
          items={{
            vendor: "厂商直接带件更换",
            stock: "库房先垫件，厂商后补",
          }}
          onValueChange={(next) => setSource(next === "stock" ? "stock" : "vendor")}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="vendor">厂商直接带件更换</SelectItem>
            <SelectItem value="stock">库房先垫件，厂商后补</SelectItem>
          </SelectContent>
        </Select>
      </label>
      {source === "vendor" ? (
        <label>
          厂商同型号新件 SN
          <Input value={serial} maxLength={128} onChange={(e) => setSerial(e.target.value)} />
        </label>
      ) : (
        <label>
          同型号库房备件
          <Select
            value={stockId || "__empty__"}
            items={[
              { value: "__empty__", label: "选择领用件" },
              ...stock.map((p) => ({
                value: p.id,
                label: `${p.serial_number || p.internal_code} · ${p.custody_path}`,
              })),
            ]}
            onValueChange={(next) => setStock(!next || next === "__empty__" ? "" : next)}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__empty__">选择领用件</SelectItem>
              {stock.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.serial_number || p.internal_code} · {p.custody_path}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      )}
      <label>
        故障件去向
        <Select
          value={disposition}
          items={{
            quarantined: "库房隔离留存",
            vendor: "交给维保厂商",
          }}
          onValueChange={(next) => setDisposition(next === "vendor" ? "vendor" : "quarantined")}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="quarantined">库房隔离留存</SelectItem>
            <SelectItem value="vendor">交给维保厂商</SelectItem>
          </SelectContent>
        </Select>
      </label>
      {disposition === "quarantined" && (
        <AssetLocationPicker
          value={location ?? null}
          onChange={(v) => setLocation(v ?? undefined)}
          idPrefix="repair-custody"
        />
      )}
      <Button
        disabled={!ready}
        onClick={() => {
          if (!failed || !ready) return
          const parts: WorkPartChange[] = [
            {
              part_id: failed.id,
              operation: "remove",
              label: failed.serial_number || failed.internal_code,
              slot_key: failed.slot_key ?? undefined,
              repair: {
                source,
                vendor: vendor.trim(),
                fault: fault.trim(),
                disposition,
                ...(source === "vendor" ? { serial: serial.trim() } : { stock_part_id: stockId }),
              },
            },
          ]
          if (source === "stock" && spare)
            parts.push({
              part_id: spare.id,
              operation: "install",
              label: spare.serial_number || spare.internal_code,
              slot_key: failed.slot_key ?? undefined,
            })
          apply(parts, disposition === "quarantined" ? location : undefined)
        }}
      >
        应用维修换件
      </Button>
    </div>
  )
}
