import { useState, type ReactNode } from "react"
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useConfirm } from "@/components/common/confirm-dialog"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { getErrorMessage } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import { cabList, cabWrite, type CabCommand, type End, type Polarity } from "@/services/cabling"

export const polarities = { unknown: "未知 · 停止追踪", straight: "直通", reverse: "反序" }
const optical = ["LC", "LC-DUPLEX", "SC", "MPO-8", "MPO-12", "MPO-24"]
export type Editor =
  | { kind: "frame" | "cable" }
  | {
      kind: "mapping"
      target: "ports" | "cables"
      id: string
      version: number
      label: string
      polarity: Polarity
    }
  | { kind: "connect" | "disconnect"; end: End }
const titles = {
  frame: "新增配线架",
  cable: "登记线缆",
  mapping: "核对映射",
  connect: "登记插接",
  disconnect: "登记拔出",
}
function Field({
  label,
  children,
  full = false,
}: {
  label: string
  children: ReactNode
  full?: boolean
}) {
  return (
    <label
      className={
        (full ? "col-span-12" : "col-span-12 sm:col-span-6") +
        " grid min-w-0 gap-1.5 text-sm font-medium"
      }
    >
      <span>{label}</span>
      {children}
    </label>
  )
}
function Options({ values }: { values: readonly string[] }) {
  return values.map((value) => (
    <SelectItem value={value} key={value}>
      {value}
    </SelectItem>
  ))
}
function PolarityInput({ value = "unknown" }: { value?: Polarity }) {
  return (
    <Field label="通道极性" full>
      <Select name="polarity" defaultValue={value} items={polarities}>
        <SelectTrigger className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(polarities).map(([key, name]) => (
            <SelectItem key={key} value={key}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}
function LocationInput() {
  const [search, setSearch] = useState("")
  const term = useDebouncedValue(search, 250)
  const query = useQuery({
    queryKey: ["cabling", "locations", term],
    queryFn: ({ signal }) => cabList("locations", { search: term, page_size: 100 }, signal),
  })
  return (
    <>
      <Field label="搜索机房或机柜" full>
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="按机房或机柜名称缩小范围"
        />
      </Field>
      <Field label="安装位置" full>
        <Select
          name="location"
          required
          defaultValue={null}
          key={term}
          disabled={query.isFetching || term !== search}
          items={(query.data?.items ?? []).map((l) => ({
            value: (l.room_id || l.id) + "/" + (l.room_id ? l.id : ""),
            label: `${l.room_id ? "机柜" : "机房"} · ${l.label}`,
          }))}
        >
          <SelectTrigger className="w-full">
            <SelectValue placeholder="请选择机房或机柜" />
          </SelectTrigger>
          <SelectContent>
            {query.data?.items.map((l) => (
              <SelectItem
                key={l.id}
                value={(l.room_id || l.id) + "/" + (l.room_id ? l.id : "")}
              >
                {l.room_id ? "机柜" : "机房"} · {l.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <QueryNote total={query.data?.total} error={query.error} />
    </>
  )
}
function QueryNote({ total, error }: { total?: number; error: Error | null }) {
  if (error)
    return (
      <p className="col-span-12 text-sm text-destructive" role="alert">
        {getErrorMessage(error, "未能加载选项")}
      </p>
    )
  if (total === 0 || (total && total > 100))
    return (
      <p className="col-span-12 text-xs text-muted-foreground">
        {total === 0 ? "没有匹配项，请调整搜索条件。" : "仅列出前 100 项，请输入更具体的名称。"}
      </p>
    )
  return null
}
function SocketInput({ end }: { end: End }) {
  const [side, setSide] = useState(end.kind === "trunk" ? "rear" : "front")
  const [search, setSearch] = useState("")
  const term = useDebouncedValue(search, 250)
  const params = { side, search: term, connector: end.connector, available: true, page_size: 100 }
  const query = useQuery({
    queryKey: ["cabling", "faces", params],
    queryFn: ({ signal }) => cabList("faces", params, signal),
  })
  return (
    <>
      <Field label="端面类型">
        <Select
          value={side}
          items={{
            front: "配线架前侧",
            rear: "配线架后侧",
            ...(end.kind === "patch" ? { device: "设备端口" } : {}),
          }}
          onValueChange={(next) => {
            if (next) setSide(next)
          }}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="front">配线架前侧</SelectItem>
            <SelectItem value="rear">配线架后侧</SelectItem>
            {end.kind === "patch" && <SelectItem value="device">设备端口</SelectItem>}
          </SelectContent>
        </Select>
      </Field>
      <Field label="搜索端面">
        <Input
          placeholder="架号或资产编码"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </Field>
      <Field label={"空闲插口 · " + end.connector} full>
        <Select
          name="termination"
          required
          defaultValue={null}
          key={side + term}
          disabled={query.isFetching || term !== search}
          items={(query.data?.items ?? []).map((f) => ({ value: f.id, label: f.label }))}
        >
          <SelectTrigger className="w-full">
            <SelectValue placeholder="选择匹配的端面" />
          </SelectTrigger>
          <SelectContent>
            {query.data?.items.map((f) => (
              <SelectItem key={f.id} value={f.id}>
                {f.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <QueryNote total={query.data?.total} error={query.error} />
    </>
  )
}
function FrameInput() {
  const [kind, setKind] = useState("odf")
  return (
    <>
      <Field label="架号">
        <Input name="code" required maxLength={64} />
      </Field>
      <Field label="名称">
        <Input name="name" required maxLength={64} />
      </Field>
      <Field label="架体类型">
        <Select
          name="kind"
          value={kind}
          items={{
            odf: "ODF 光纤配线架",
            panel: "配线架",
          }}
          onValueChange={(next) => {
            if (next) setKind(next)
          }}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="odf">ODF 光纤配线架</SelectItem>
            <SelectItem value="panel">配线架</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      <Field label="端口接口">
        <Select
          name="connector"
          key={kind}
          defaultValue={optical[0]}
          items={(kind === "odf" ? optical : [...optical, "RJ45"]).map((v) => ({
            value: v,
            label: v,
          }))}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <Options values={kind === "odf" ? optical : [...optical, "RJ45"]} />
          </SelectContent>
        </Select>
      </Field>
      <Field label="盘数">
        <Input name="trays" type="number" min={1} max={48} defaultValue={1} required />
      </Field>
      <Field label="每盘端口数">
        <Input name="ports" type="number" min={1} max={96} defaultValue={12} required />
      </Field>
      <LocationInput />
    </>
  )
}
function CableInput() {
  const [media, setMedia] = useState("OS2")
  const copper = media.startsWith("CAT")
  return (
    <>
      <Field label="线缆编号" full>
        <Input name="code" required maxLength={64} />
      </Field>
      <Field label="线缆类型">
        <Select
          name="kind"
          key={String(copper)}
          defaultValue="patch"
          items={{
            patch: "跳线",
            ...(!copper ? { trunk: "主干" } : {}),
          }}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="patch">跳线</SelectItem>
            {!copper && <SelectItem value="trunk">主干</SelectItem>}
          </SelectContent>
        </Select>
      </Field>
      <Field label="介质">
        <Select
          name="media"
          value={media}
          items={["OS2", "OM3", "OM4", "OM5", "CAT6", "CAT6A"].map((v) => ({ value: v, label: v }))}
          onValueChange={(next) => {
            if (next) setMedia(next)
          }}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <Options values={["OS2", "OM3", "OM4", "OM5", "CAT6", "CAT6A"]} />
          </SelectContent>
        </Select>
      </Field>
      <Field label="长度（米）">
        <Input type="number" name="length" min={0.01} max={1000000} step={0.01} required />
      </Field>
      <Field label={copper ? "通道数" : "纤芯数"}>
        <Input
          type="number"
          name="count"
          key={String(copper)}
          readOnly={copper}
          min={1}
          max={288}
          defaultValue={copper ? 1 : 2}
          required
        />
      </Field>
      {["A", "B"].map((side) => (
        <Field key={side} label={side + " 端接口"}>
          <Select
            name={side}
            key={String(copper)}
            defaultValue={copper ? "RJ45" : "LC-DUPLEX"}
            items={(copper ? ["RJ45"] : optical).map((v) => ({ value: v, label: v }))}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <Options values={copper ? ["RJ45"] : optical} />
            </SelectContent>
          </Select>
        </Field>
      ))}
      {!copper && (
        <>
          <PolarityInput />
          <p className="col-span-12 text-xs text-muted-foreground">
            LC 和 SC 为单芯，LC-DUPLEX 为双芯，MPO
            按标注芯数成组。纤芯数须能整除为两端的完整插头组。
          </p>
        </>
      )}
    </>
  )
}
export function CablingDialog({ editor: e, close }: { editor: Editor; close: () => void }) {
  const client = useQueryClient()
  const confirm = useConfirm()
  const save = useMutation({
    mutationFn: cabWrite,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["cabling"] })
      notify.success(titles[e.kind] + "成功")
      close()
    },
  })
  const submit = async (form: FormData) => {
    const val = (k: string) => String(form.get(k) ?? "").trim()
    const evidence = val("evidence")
    let cmd: CabCommand
    if (e.kind === "frame") {
      const [room_id, rack_id] = val("location").split("/")
      if (!room_id) return notify.error("请选择安装位置")
      cmd = {
        path: "frames",
        body: {
          room_id,
          rack_id: rack_id || undefined,
          code: val("code"),
          name: val("name"),
          kind: val("kind"),
          trays: Number(val("trays")),
          ports_per_tray: Number(val("ports")),
          connector: val("connector"),
        },
      }
    } else if (e.kind === "cable") {
      cmd = {
        path: "cables",
        body: {
          code: val("code"),
          kind: val("kind"),
          media: val("media"),
          length_m: Number(val("length")),
          core_count: Number(val("count")),
          connector_a: val("A"),
          connector_b: val("B"),
          polarity: val("polarity") || "straight",
        },
      }
    } else if (e.kind === "mapping") {
      cmd = {
        path: `${e.target}/${e.id}/mapping`,
        body: { expected_version: e.version, polarity: val("polarity"), evidence },
      }
      if (
        e.polarity !== "unknown" &&
        !(await confirm({
          title: "更改已核对的映射？",
          description: e.label + " 的原映射将失效，已登记的插头保持原位。",
          confirmText: "确认更改",
        }))
      )
        return
    } else if (e.kind === "connect") {
      if (!val("termination")) return notify.error("请选择端面")
      cmd = {
        path: `ends/${e.end.id}/connect`,
        body: { expected_version: e.end.version, termination_id: val("termination"), evidence },
      }
    } else if (e.kind === "disconnect" && e.end.connection_id) {
      if (
        !(await confirm({
          title: "确认只拔出这一端？",
          description:
            e.end.label + " 将从 " + e.end.face_label + " 拔出，其他插头的连接保持不变。",
          confirmText: "确认拔出",
        }))
      )
        return
      cmd = {
        path: `ends/${e.end.id}/disconnect`,
        body: { expected_version: e.end.version, connection_id: e.end.connection_id, evidence },
      }
    } else return
    save.mutate(cmd)
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) close()
      }}
    >
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{titles[e.kind]}</DialogTitle>
          <DialogDescription>
            {e.kind === "frame"
              ? "按盘生成前后端面，内部映射初始为未知。"
              : e.kind === "cable"
                ? "登记后按芯数和接口生成两端插头。"
                : e.kind === "mapping"
                  ? e.label + " · 直通按原序，反序按全部通道倒序。"
                  : "end" in e
                    ? e.end.label + " · " + (e.end.face_label || e.end.connector)
                    : ""}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-5"
          onSubmit={(ev) => {
            ev.preventDefault()
            void submit(new FormData(ev.currentTarget))
          }}
        >
          <div className="grid grid-cols-12 gap-3">
            {e.kind === "frame" && <FrameInput />}
            {e.kind === "cable" && <CableInput />}
            {e.kind === "mapping" && <PolarityInput value={e.polarity} />}
            {e.kind === "connect" && <SocketInput end={e.end} />}
            {e.kind !== "frame" && e.kind !== "cable" && (
              <Field label="现场依据" full>
                <Input
                  name="evidence"
                  required
                  maxLength={512}
                  placeholder="核对标签、工单号或现场记录"
                />
              </Field>
            )}
          </div>
          {save.isError && (
            <p className="text-sm text-destructive" role="alert">
              {getErrorMessage(save.error, "登记失败，请刷新后核对")}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" type="button" disabled={save.isPending} onClick={close}>
              取消
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? "正在保存…" : "保存"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
