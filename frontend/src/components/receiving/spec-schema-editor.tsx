import { useEffect, useState } from "react"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import {
  BYTES_PER_GB,
  CAPACITY_GB_PRESETS,
  formatBytesAsGBInput,
  gbToBytes,
  type AssetSpec,
  type SpecSchemaDTO,
  type SpecSchemaFieldDTO,
} from "@/services/receiving-metadata"
import { formatBytes, labelSpecField } from "./receiving-meta"

export function validateSpecAgainstSchema(
  spec: Record<string, unknown>,
  schema?: SpecSchemaDTO,
): string | null {
  if (!schema) return null
  for (const field of schema.fields) {
    if (field.name === "schema_version") continue
    const val = spec[field.name]
    const empty = val === undefined || val === null || val === ""
    if (field.required && empty) {
      return `请填写必填规格字段「${labelSpecField(field)}」`
    }
    if (empty) continue
    if (field.type === "integer" || field.type === "number") {
      const n = typeof val === "number" ? val : Number(val)
      if (!Number.isFinite(n)) {
        return `规格字段「${labelSpecField(field)}」必须为有效数字`
      }
      if (field.type === "integer" && !Number.isInteger(n)) {
        return `规格字段「${labelSpecField(field)}」必须为整数`
      }
      if (field.minimum !== undefined && n < field.minimum) {
        if (field.unit === "bytes" && field.minimum === 1) {
          return `规格字段「${labelSpecField(field)}」必须大于 0`
        }
        if (field.unit === "bytes") {
          return `规格字段「${labelSpecField(field)}」不能小于 ${formatBytesAsGBInput(field.minimum)} GB`
        }
        return `规格字段「${labelSpecField(field)}」不能小于 ${field.minimum}`
      }
      if (field.maximum !== undefined && n > field.maximum) {
        if (field.unit === "bytes") {
          return `规格字段「${labelSpecField(field)}」不能大于 ${Math.floor(field.maximum / BYTES_PER_GB)} GB`
        }
        return `规格字段「${labelSpecField(field)}」不能大于 ${field.maximum}`
      }
    }
    if (field.type === "string" && typeof val === "string") {
      if (field.max_length && val.trim().length > field.max_length) {
        return `规格字段「${labelSpecField(field)}」长度不能超过 ${field.max_length}`
      }
      if (field.enum && field.enum.length > 0 && !field.enum.includes(val)) {
        return `规格字段「${labelSpecField(field)}」选项无效`
      }
    }
  }
  return null
}

function ByteSizeSelect({
  id,
  field,
  value,
  disabled,
  onChange,
}: {
  id: string
  field: SpecSchemaFieldDTO
  value: unknown
  disabled?: boolean
  onChange: (nextBytes: number | null) => void
}) {
  const numericBytes = typeof value === "number" && Number.isFinite(value) ? value : null
  const isPreset =
    numericBytes !== null && CAPACITY_GB_PRESETS.some((gb) => gb * BYTES_PER_GB === numericBytes)

  const emptyLabel = field.required ? "请选择" : "未指定"
  const options = [
    { value: "__empty__", label: emptyLabel },
    ...(numericBytes !== null && !isPreset
      ? [{ value: String(numericBytes), label: `${formatBytesAsGBInput(numericBytes)} GB` }]
      : []),
    ...CAPACITY_GB_PRESETS.map((gb) => ({
      value: String(gb * BYTES_PER_GB),
      label: `${gb} GB`,
    })),
  ]

  return (
    <Select
      items={options}
      disabled={disabled}
      value={numericBytes !== null ? String(numericBytes) : "__empty__"}
      onValueChange={(raw) => {
        if (!raw || raw === "__empty__") {
          onChange(null)
          return
        }
        const n = Number(raw)
        onChange(Number.isFinite(n) ? n : null)
      }}
    >
      <SelectTrigger id={id} className="w-full">
        <SelectValue placeholder={emptyLabel} />
      </SelectTrigger>
      <SelectContent>
        {options.map((opt) => (
          <SelectItem key={opt.value} value={opt.value}>
            {opt.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function ByteSizeInput({
  id,
  field,
  value,
  disabled,
  onChange,
}: {
  id: string
  field: SpecSchemaFieldDTO
  value: unknown
  disabled?: boolean
  onChange: (nextBytes: number | string | null) => void
}) {
  const numericBytes = typeof value === "number" && Number.isFinite(value) ? value : null
  const [text, setText] = useState(() => formatBytesAsGBInput(numericBytes))

  useEffect(() => {
    const currentBytes = text.trim() === "" ? null : gbToBytes(Number(text))
    if (numericBytes !== currentBytes) {
      setText(formatBytesAsGBInput(numericBytes))
    }
  }, [numericBytes, text])

  return (
    <div className="relative">
      <Input
        id={id}
        type="number"
        step="any"
        min={field.minimum === 0 ? 0 : undefined}
        disabled={disabled}
        className="pr-10"
        value={text}
        placeholder="请输入 GB"
        onChange={(e) => {
          const raw = e.target.value
          setText(raw)
          if (raw.trim() === "") {
            onChange(null)
            return
          }
          const parsedGb = Number(raw)
          if (!Number.isFinite(parsedGb)) {
            onChange(raw)
            return
          }
          onChange(gbToBytes(parsedGb))
        }}
      />
      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
        GB
      </span>
    </div>
  )
}

function renderSpecValue(field: SpecSchemaFieldDTO, value: unknown): string {
  if (value === undefined || value === null || value === "") return "—"
  if (field.type === "boolean") return value ? "是" : "否"
  if (field.unit === "bytes" && typeof value === "number") return formatBytes(value)
  if (field.unit) return `${value} ${field.unit}`
  return String(value)
}

export function SpecSchemaEditor({
  schema,
  kind,
  value,
  onChange,
  disabled,
}: {
  schema?: SpecSchemaDTO
  kind?: string
  value: AssetSpec
  onChange: (next: AssetSpec) => void
  disabled?: boolean
}) {
  if (!schema) {
    return (
      <div className="rounded-lg border border-dashed p-4 text-xs text-muted-foreground">
        暂未加载到规格定义（请稍候或刷新元数据）。
      </div>
    )
  }

  const isMemorySchema = kind === "memory" || schema.fields.some((f) => f.name === "memory_generation")
  const editableFields = schema.fields.filter((f) => f.name !== "schema_version")
  const regularFieldCount = editableFields.filter((f) => f.name !== "description").length
  const regularColClass =
    regularFieldCount >= 4
      ? "col-span-12 sm:col-span-6 lg:col-span-4 xl:col-span-3 space-y-1.5"
      : regularFieldCount === 3
        ? "col-span-12 sm:col-span-6 lg:col-span-4 space-y-1.5"
        : "col-span-12 sm:col-span-6 xl:col-span-4 space-y-1.5"

  const setField = (name: string, nextVal: unknown) => {
    onChange({
      ...value,
      schema_version: schema.schema_version,
      [name]: nextVal,
    })
  }

  return (
    <div className="grid grid-cols-12 gap-4">
      {editableFields.map((field) => {
        const current = value[field.name]
        const fieldId = `spec-${field.name}`
        const isTextarea = field.name === "description"

        return (
          <div
            key={field.name}
            className={isTextarea ? "col-span-12 space-y-1.5" : regularColClass}
          >
            <Label htmlFor={fieldId} className="text-xs font-medium flex items-center gap-1">
              <span>{labelSpecField(field)}</span>
              {field.required && <span className="text-destructive">*</span>}
            </Label>

            {field.type === "boolean" ? (
              <div className="flex h-8 items-center gap-2 rounded-lg border border-input bg-background px-2.5">
                <Checkbox
                  id={fieldId}
                  checked={Boolean(current)}
                  disabled={disabled}
                  onCheckedChange={(checked) => setField(field.name, checked ? true : null)}
                />
                <label htmlFor={fieldId} className="text-xs text-muted-foreground select-none cursor-pointer">
                  {current === true ? "是" : current === false ? "否" : "未设置 / 否"}
                </label>
              </div>
            ) : field.enum && field.enum.length > 0 ? (() => {
              const emptyLabel = field.required ? "请选择" : "未指定"
              const items = [
                { value: "__empty__", label: emptyLabel },
                ...field.enum.map((opt) => ({ value: opt, label: opt })),
              ]
              return (
                <Select
                  items={items}
                  value={typeof current === "string" && current !== "" ? current : "__empty__"}
                  disabled={disabled}
                  onValueChange={(next) => setField(field.name, !next || next === "__empty__" ? null : next)}
                >
                  <SelectTrigger id={fieldId} className="w-full">
                    <SelectValue placeholder={emptyLabel} />
                  </SelectTrigger>
                  <SelectContent>
                    {items.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )
            })() : isTextarea ? (
              <Textarea
                id={fieldId}
                rows={2}
                disabled={disabled}
                maxLength={field.max_length}
                value={typeof current === "string" ? current : ""}
                placeholder="可选补充说明"
                onChange={(e) => setField(field.name, e.target.value || null)}
              />
            ) : field.unit === "bytes" && field.name === "capacity_bytes" && isMemorySchema ? (
              <ByteSizeSelect
                id={fieldId}
                field={field}
                value={current}
                disabled={disabled}
                onChange={(nextBytes) => setField(field.name, nextBytes)}
              />
            ) : field.unit === "bytes" ? (
              <ByteSizeInput
                id={fieldId}
                field={field}
                value={current}
                disabled={disabled}
                onChange={(nextBytes) => setField(field.name, nextBytes)}
              />
            ) : field.type === "integer" || field.type === "number" ? (
              <Input
                id={fieldId}
                type="number"
                step={field.type === "integer" ? 1 : "any"}
                min={field.minimum}
                max={field.maximum}
                disabled={disabled}
                value={current === undefined || current === null ? "" : String(current)}
                placeholder={field.unit ? `单位: ${field.unit}` : "请输入数值"}
                onChange={(e) => {
                  const raw = e.target.value
                  if (raw === "") {
                    setField(field.name, null)
                    return
                  }
                  const n = Number(raw)
                  setField(field.name, Number.isFinite(n) ? n : raw)
                }}
              />
            ) : (
              <Input
                id={fieldId}
                type="text"
                maxLength={field.max_length}
                disabled={disabled}
                value={typeof current === "string" ? current : ""}
                placeholder="请输入"
                onChange={(e) => setField(field.name, e.target.value || null)}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}

export function SpecSummaryGrid({
  schema,
  spec,
}: {
  schema?: SpecSchemaDTO
  spec?: AssetSpec | null
}) {
  if (!spec) return <p className="text-xs text-muted-foreground">暂无规格信息</p>
  if (!schema) {
    const entries = Object.entries(spec).filter(([k, v]) => k !== "schema_version" && v !== null && v !== undefined && v !== "")
    if (entries.length === 0) return <p className="text-xs text-muted-foreground">未录入规格参数</p>
    return (
      <div className="grid grid-cols-12 gap-3 text-xs">
        {entries.map(([key, val]) => (
          <div key={key} className="col-span-6 md:col-span-4 rounded-md border bg-muted/20 p-2.5">
            <div className="text-muted-foreground">{key}</div>
            <div className="mt-1 font-medium text-foreground">{String(val)}</div>
          </div>
        ))}
      </div>
    )
  }

  const fields = schema.fields.filter((f) => f.name !== "schema_version")
  const summaryColClass =
    fields.filter((f) => f.name !== "description").length >= 4
      ? "col-span-6 md:col-span-4 xl:col-span-3 rounded-md border bg-muted/20 p-2.5"
      : "col-span-6 md:col-span-4 rounded-md border bg-muted/20 p-2.5"
  return (
    <div className="grid grid-cols-12 gap-3 text-xs">
      {fields.map((field) => {
        const displayValue = renderSpecValue(field, spec[field.name])
        const isEmpty = displayValue === "—"
        return (
          <div
            key={field.name}
            className={field.name === "description" ? "col-span-12 rounded-md border bg-muted/20 p-2.5" : summaryColClass}
          >
            <div className="text-muted-foreground">{labelSpecField(field)}</div>
            <div className={isEmpty ? "mt-1 text-muted-foreground" : "mt-1 font-medium text-foreground"}>
              {displayValue}
            </div>
          </div>
        )
      })}
    </div>
  )
}
