import { useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { AssetLocationPicker } from "@/components/receiving/asset-location-picker"
import { useConfirm } from "@/components/common/confirm-dialog"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { getErrorMessage } from "@/lib/api-error"
import { formatDateTime } from "@/lib/format"
import { queryKeys } from "@/lib/query-keys"
import { assetsService, type RepairStep, type WarrantyRepairListItem } from "@/services/assets"
import { createIdempotencyKey, type AssetLocationInput } from "@/services/receiving-metadata"
import { useAuth } from "@/stores/auth-context"

const labels = {
  send: "登记返厂",
  return: "登记返回",
  request: "申请报废",
  approve: "批准报废",
  reject: "退回申请",
  dispose: "完成报废交接",
}
const permissions = {
  send: "rma",
  return: "rma",
  request: "disposal-request",
  approve: "disposal-approve",
  reject: "disposal-approve",
  dispose: "disposal-complete",
}
const states = {
  open: "待处置",
  sent: "已返厂",
  returned: "已返回",
  requested: "待报废审批",
  approved: "待报废交接",
  disposed: "已报废",
}
const coverage = { active: "在保", pending: "尚未起保", expired: "已过保", unknown: "待核实" }

export function RepairHandling({ repair: r }: { repair: WarrantyRepairListItem }) {
  const { can, user } = useAuth()
  const state = r.handling_state ?? "open"
  const [step, setStep] = useState<RepairStep | null>(null)
  const [reference, setRef] = useState("")
  const [serial, setSerial] = useState("")
  const [location, setLocation] = useState<AssetLocationInput | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [key, setKey] = useState("")
  const [version, setVersion] = useState(r.version)
  const confirm = useConfirm()
  const client = useQueryClient()
  const mutation = useMutation({
    mutationFn: async (action: RepairStep) => {
      if (action === "dispose" && file) {
        const form = new FormData()
        form.set("expected_version", String(version))
        form.set("reference", reference.trim())
        form.set("file", file)
        return assetsService.handleRepair(r, action, form, key)
      }
      return assetsService.handleRepair(
        r,
        action,
        {
          expected_version: version,
          reference: reference.trim(),
          ...(action === "return" ? { serial: serial.trim(), location } : {}),
        },
        key,
      )
    },
    onSuccess: async () => {
      setStep(null)
      await Promise.all([
        client.invalidateQueries({ queryKey: ["device-repairs"] }),
        client.invalidateQueries({ queryKey: queryKeys.assetComponentsAll }),
      ])
    },
    onError: () => client.invalidateQueries({ queryKey: ["device-repairs"] }),
  })
  const events = r.handling_events ?? []
  const steps: RepairStep[] =
    state === "open"
      ? r.disposition === "vendor"
        ? ["send"]
        : ["send", "request"]
      : state === "sent"
        ? ["return"]
        : state === "returned" && r.received_id !== r.returned_part_id
          ? ["request"]
          : state === "requested" && events.at(-1)?.actor !== user?.id
            ? ["approve", "reject"]
            : state === "approved"
              ? ["dispose"]
              : []
  const w = r.coverage
  return (
    <div className="space-y-2">
      <p>
        报修时维保 ·{" "}
        {w
          ? [coverage[w.status], w.checked_on, w.terms.contract_no, w.terms.provider, w.terms.sla]
              .filter(Boolean)
              .join(" · ")
          : "待核实（无历史快照）"}
      </p>
      <p>故障件处置 · {states[state]}</p>
      {events.map((e, i) => (
        <p key={i}>
          {formatDateTime(e.at)} · {labels[e.step]} · {e.serial} · {e.reference} · 经办账号{" "}
          {e.actor}
        </p>
      ))}
      {state === "disposed" && (
        <a className="text-primary underline" href={assetsService.repairCertificateUrl(r)}>
          下载处置凭证（PDF）
        </a>
      )}
      {!step &&
        steps
          .filter((s) => can("assets:components:" + permissions[s]))
          .map((s) => (
            <Button
              key={s}
              variant="outline"
              size="sm"
              onClick={() => {
                mutation.reset()
                setStep(s)
                setVersion(r.version)
                setRef("")
                setSerial("")
                setFile(null)
                setLocation(null)
                setKey(createIdempotencyKey(s))
              }}
            >
              {labels[s]}
            </Button>
          ))}
      {step && (
        <fieldset
          disabled={mutation.isPending}
          className="grid gap-2 rounded-lg border p-3"
          onChange={() => setKey(createIdempotencyKey(step))}
        >
          <legend>{labels[step]}</legend>
          <label>
            {step === "send"
              ? "厂商受理单号与交接人"
              : step === "dispose"
                ? "交接人、接收单位与处置方式"
                : "办理说明或交接凭据编号"}
            <Input maxLength={512} value={reference} onChange={(e) => setRef(e.target.value)} />
          </label>
          {step === "return" && (
            <>
              <label>
                实际返回件 SN
                <Input maxLength={128} value={serial} onChange={(e) => setSerial(e.target.value)} />
              </label>
              <p>返回件隔离库位</p>
              <AssetLocationPicker
                value={location}
                onChange={(v) => {
                  setLocation(v)
                  setKey(createIdempotencyKey(step))
                }}
              />
            </>
          )}
          {step === "dispose" && (
            <label>
              交接及介质擦除或销毁凭证（PDF，最多 10 MiB）
              <Input
                type="file"
                accept="application/pdf"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </label>
          )}
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={
                !reference.trim() ||
                (step === "return" && (!serial.trim() || !location?.warehouse_id)) ||
                (step === "dispose" && (!file || file.size > 10 * 1024 * 1024))
              }
              onClick={async () => {
                if (
                  step !== "dispose" ||
                  (await confirm({ title: "确认完成报废交接？", description: r.failed_label }))
                )
                  mutation.mutate(step)
              }}
            >
              保存
            </Button>
            <Button size="sm" variant="outline" onClick={() => setStep(null)}>
              取消
            </Button>
          </div>
          {mutation.isError && <p role="alert">{getErrorMessage(mutation.error)}</p>}
        </fieldset>
      )}
    </div>
  )
}
