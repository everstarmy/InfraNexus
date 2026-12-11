import { useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useConfirm } from "@/components/common/confirm-dialog"
import { Button } from "@/components/ui/button"
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { getErrorMessage, isVersionConflict } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import { formatYuan, parseUnitPrice, warrantyLabel } from "@/lib/procurement"
import { queryKeys } from "@/lib/query-keys"
import type { ArrivalOrderDTO, ArrivalLineDTO } from "@/services/arrival-orders"
import { WarrantyFields, validWarranty } from "@/components/receiving/warranty-fields"
import { procurement, type Warranty } from "@/services/procurement"
import { createIdempotencyKey } from "@/services/receiving-metadata"
import { useAuth } from "@/stores/auth-context"

interface Props {
  order: ArrivalOrderDTO
  lines: ArrivalLineDTO[]
  ready: boolean
  dirty: boolean
  names: Map<string, string>
  onStartReceiving?: () => void
  launchingReceipt?: boolean
}
export function OrderCommercial({
  order,
  lines,
  ready,
  dirty,
  names,
  onStartReceiving,
  launchingReceipt = false,
}: Props) {
  const { can } = useAuth()
  const client = useQueryClient()
  const confirm = useConfirm()
  const [page, setPage] = useState(1)
  const [number, setNumber] = useState(order.contract_no ?? "")
  const [warranty, setWarranty] = useState<Warranty>({})
  const hasPeriod = Boolean(warranty.months || warranty.start_date) && validWarranty(warranty)
  const [file, setFile] = useState<File | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const fileInput = useRef<HTMLInputElement>(null)
  const submitKey = useRef({ payload: "", key: "" })
  const uploadKey = useRef("")
  const uploadVersion = useRef(order.version)
  const read = can("arrival-orders:contract-read")
  const manage =
    can("arrival-orders:contract-manage") &&
    order.state !== "canceled" &&
    (order.state === "draft" || Boolean(order.submitted_contract_id))
  const submit = can("arrival-orders:submit") && order.allowed_actions.includes("submit")
  const showPrices = can("arrival-orders:pricing") && order.state !== "draft"
  const scope = [...queryKeys.arrivalOrdersAll, order.id]
  const contracts = useQuery({
    queryKey: [...scope, "contracts", page],
    queryFn: ({ signal }) => procurement.contracts(order.id, page, signal),
    enabled: read,
  })
  const pricing = useQuery({
    queryKey: [...scope, "pricing"],
    queryFn: ({ signal }) => procurement.pricing(order.id, signal),
    enabled: showPrices,
  })
  const invalidate = () => client.invalidateQueries({ queryKey: queryKeys.arrivalOrdersAll })
  const onError = (err: unknown) => {
    notify.error(getErrorMessage(err, "操作失败，请重试"))
    if (isVersionConflict(err)) void invalidate()
  }
  const upload = useMutation({
    mutationFn: () => {
      if (!file || !(order.contract_no || number.trim())) throw new Error("请选择合同并填写编号")
      if (!hasPeriod) throw new Error("请填写合同约定的设备维保周期")
      const form = new FormData()
      form.set("warranty", JSON.stringify(warranty))
      form.set("file", file)
      form.set("contract_no", order.contract_no || number.trim())
      form.set("expected_version", String(order.version))
      if (uploadVersion.current !== order.version) {
        uploadKey.current = ""
        uploadVersion.current = order.version
      }
      uploadKey.current ||= createIdempotencyKey("contract")
      return procurement.upload(order.id, form, uploadKey.current)
    },
    onSuccess: async () => {
      setFile(null)
      if (fileInput.current) fileInput.current.value = ""
      setPage(1)
      uploadKey.current = ""
      await Promise.all([
        invalidate(),
        client.invalidateQueries({ queryKey: queryKeys.assetDevicesAll }),
        client.invalidateQueries({ queryKey: ["work-orders", "options"] }),
      ])
      notify.success("合同已上传")
    },
    onError,
  })
  const prices = lines.map((line) => ({
    line_id: line.id,
    unit_price_cents: parseUnitPrice(values[line.id] ?? ""),
  }))
  const complete = ready && prices.length > 0 && prices.every((p) => p.unit_price_cents !== null)
  const total = complete
    ? prices.reduce((n, p, i) => n + p.unit_price_cents! * lines[i].planned_quantity, 0)
    : null
  const send = useMutation({
    mutationFn: () => {
      if (!complete || dirty || !order.contract_no)
        throw new Error("请先保存订单、上传合同并填写全部单价")
      const payload = JSON.stringify([order.version, prices])
      if (submitKey.current.payload !== payload)
        submitKey.current = { payload, key: createIdempotencyKey("submit") }
      return procurement.submit(
        order.id,
        order.version,
        prices.map((p) => ({ ...p, unit_price_cents: p.unit_price_cents! })),
        submitKey.current.key,
      )
    },
    onSuccess: async () => {
      setValues({})
      await Promise.all([invalidate(), client.invalidateQueries({queryKey:["procurement","supplier-spend"]})])
      notify.success("订单已提交，可开始分批验收")
    },
    onError,
  })
  return (
    <div className="grid grid-cols-12 gap-4">
      {(read || manage) && (
        <Card className="col-span-12 lg:col-span-5">
          <CardHeader>
            <CardTitle>采购合同</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {manage && (
              <form
                className="grid gap-3"
                onSubmit={(e) => {
                  e.preventDefault()
                  upload.mutate()
                }}
              >
                <label className="grid gap-1 text-sm">
                  合同编号
                  <Input
                    required
                    maxLength={128}
                    readOnly={Boolean(order.contract_no)}
                    value={order.contract_no || number}
                    onChange={(e) => {
                      setNumber(e.target.value)
                      uploadKey.current = ""
                    }}
                  />
                </label>
                <label className="grid gap-1 text-sm">
                  {order.state === "draft" ? "合同原件" : "补充文件"}（PDF，最大 10 MiB）
                  <Input
                    type="file"
                    ref={fileInput}
                    accept=".pdf,application/pdf"
                    required
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      uploadKey.current = ""
                      if (f && (f.size > 10485760 || !/\.pdf$/i.test(f.name))) {
                        notify.warning("请选择不超过 10 MiB 的 PDF")
                        e.target.value = ""
                        setFile(null)
                      } else setFile(f ?? null)
                    }}
                  />
                </label>
                <WarrantyFields
                  value={warranty}
                  showContractNumber={false}
                  onChange={(next) => {
                    setWarranty(next)
                    uploadKey.current = ""
                  }}
                />
                <Button
                  className="justify-self-start"
                  disabled={
                    dirty || !file || !hasPeriod || (!number.trim() && !order.contract_no) || upload.isPending
                  }
                  variant="outline"
                  type="submit"
                >
                  {upload.isPending ? "上传中…" : "上传合同"}
                </Button>
              </form>
            )}
            {read &&
              (contracts.isError ? (
                <Button variant="outline" onClick={() => contracts.refetch()}>
                  合同加载失败，重试
                </Button>
              ) : contracts.isPending ? (
                <p>正在读取合同…</p>
              ) : (
                <>
                  {!contracts.data.data.total && (
                    <p className="text-sm text-muted-foreground">尚未上传合同</p>
                  )}
                  {contracts.data.data.items.map((f) => (
                    <div key={f.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-t pt-2 text-sm">
                      <span className="shrink-0 text-muted-foreground">
                        {f.id === order.submitted_contract_id
                          ? "已签定稿"
                          : f.kind === "original"
                            ? "原件"
                            : "补充"}{" "}
                        v{f.revision}
                      </span>
                      <a
                        href={procurement.downloadUrl(order.id, f.id)}
                        download
                        title={f.filename}
                        className="max-w-full truncate text-primary underline"
                      >
                        {f.filename}
                      </a>
                      <span>{f.warranty ? warrantyLabel(f.warranty) : "沿用原维保条款"}</span>
                    </div>
                  ))}
                  {contracts.data.data.total > 10 && (
                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        disabled={page === 1}
                        onClick={() => setPage(page - 1)}
                      >
                        上一页
                      </Button>
                      <Button
                        variant="outline"
                        disabled={page * 10 >= contracts.data.data.total}
                        onClick={() => setPage(page + 1)}
                      >
                        下一页
                      </Button>
                    </div>
                  )}
                </>
              ))}
          </CardContent>
        </Card>
      )}
      {(submit || showPrices) && (
        <Card className="col-span-12 lg:col-span-7">
          <CardHeader>
            <CardTitle>{submit ? "核价与正式提交" : "已提交价格"}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {submit && (
              <>
                {!order.contract_no && <p className="text-sm">正式提交前请上传合同原件。</p>}
                {dirty && <p>请先保存基本资料。</p>}
                {lines.map((line) => (
                  <label
                    key={line.id}
                    className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 text-sm"
                  >
                    <span>
                      #{line.line_no}{" "}
                      {names.get(line.device_model_revision_id) ?? line.device_model_revision_id} ·{" "}
                      {line.planned_quantity} 台
                    </span>
                    <span className="flex items-center gap-2">
                      含税单价（元）
                      <Input
                        className="w-32"
                        inputMode="decimal"
                        placeholder="0.00"
                        value={values[line.id] ?? ""}
                        onChange={(e) => setValues({ ...values, [line.id]: e.target.value })}
                      />
                    </span>
                  </label>
                ))}
                <p className="text-xs text-muted-foreground">
                  每行填写 0 至 9,000,000 元，最多两位小数。免费设备请填写 0。
                </p>
                <p className="font-medium">
                  订单合计　{total === null ? "待完整核价" : formatYuan(total)}
                </p>
                <Button
                  disabled={
                    !complete || dirty || !order.contract_no || send.isPending || upload.isPending
                  }
                  onClick={() =>
                    confirm({
                      title: "正式提交订单？",
                      description: `含税合计 ${formatYuan(total)}。提交后所有角色都无法更改价格、数量及配置。`,
                      confirmText: "确认提交并锁价",
                      tone: "default",
                      onConfirm: () => send.mutateAsync(),
                    })
                  }
                >
                  正式提交订单
                </Button>
              </>
            )}
            {showPrices &&
              (pricing.isError ? (
                <Button variant="outline" onClick={() => pricing.refetch()}>
                  金额加载失败，重试
                </Button>
              ) : pricing.isPending ? (
                <p>正在读取金额…</p>
              ) : (
                <>
                  {pricing.data.data.lines.map((p) => {
                    const matchedLine = lines.find((l) => l.id === p.line_id)
                    const modelLabel = matchedLine
                      ? names.get(matchedLine.device_model_revision_id)
                      : undefined
                    return (
                      <div
                        key={p.line_id}
                        className="flex flex-wrap justify-between gap-2 border-b pb-2 text-sm"
                      >
                        <span>
                          明细 #{p.line_no}
                          {modelLabel ? ` · ${modelLabel}` : ""} · {p.quantity} 台
                        </span>
                        <span>
                          {formatYuan(p.unit_price_cents)} / 台　小计 {formatYuan(p.amount_cents)}
                        </span>
                      </div>
                    )
                  })}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <p className="font-medium">
                      含税合计　{formatYuan(pricing.data.data.total_cents)}
                    </p>
                    {order.state === "open" && onStartReceiving && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={launchingReceipt}
                        onClick={onStartReceiving}
                      >
                        {launchingReceipt ? "创建验收单中..." : "发起分批验收 →"}
                      </Button>
                    )}
                  </div>
                </>
              ))}
          </CardContent>
        </Card>
      )}
    </div>
  )
}
