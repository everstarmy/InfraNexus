import type { ColumnDef } from "@/components/data-table"
import { cn } from "@/lib/utils"
import type { AssetDeviceDTO } from "@/services/assets"

const hardwareColumns = [
  { id: "server_cpu", label: "CPU", kind: "cpu", size: 205, minSize: 140 },
  { id: "server_memory", label: "内存", kind: "memory", size: 220, minSize: 145 },
  { id: "server_disks", label: "硬盘", kind: "disk", size: 270, minSize: 165 },
  { id: "server_nic", label: "网卡", kind: "nic", size: 210, minSize: 140 },
  { id: "server_hba", label: "HBA 卡", kind: "hba", size: 205, minSize: 135 },
  { id: "server_raid", label: "RAID 卡", kind: "controller", size: 230, minSize: 145 },
]

export const serverPropertyColumnLabels = {
  ...Object.fromEntries(hardwareColumns.map(({ id, label }) => [id, label])),
  management_ips: "管理 IP",
}

interface InstalledModel {
  name: string
  quantity: number
  text: string
}

function installedModels(row: AssetDeviceDTO, kind: string): InstalledModel[] {
  const models = new Map<string, number>()
  for (const part of row.hardware ?? []) {
    if (part.kind === kind) models.set(part.name, (models.get(part.name) ?? 0) + part.quantity)
  }
  return [...models].map(([name, quantity]) => ({
    name,
    quantity,
    text: `${quantity} × ${name}`,
  }))
}

export const serverPropertyColumns: ColumnDef<AssetDeviceDTO>[] = [
  ...hardwareColumns.map(
    ({ id, label, kind, size, minSize }) =>
      ({
        id,
        accessorFn: (row: AssetDeviceDTO) =>
          installedModels(row, kind)
            .map((item) => item.text)
            .join("\n"),
        header: label,
        size,
        minSize,
        meta: {
          autoSizeText: (row: AssetDeviceDTO) =>
            installedModels(row, kind).reduce(
              (longest, item) => (item.text.length > longest.length ? item.text : longest),
              "",
            ),
          export: {
            enabled: true,
            label,
            value: (row: AssetDeviceDTO) =>
              installedModels(row, kind)
                .map((item) => item.text)
                .join("\n"),
          },
        },
        cell: ({ row }) => {
          const items = installedModels(row.original, kind)
          return items.length ? (
            <ul className="space-y-1.5">
              {items.map(({ name, quantity, text }) => (
                <li key={text} title={text} className="flex min-w-0">
                  <span className="inline-flex max-w-full items-stretch overflow-hidden rounded-md border border-border/65 bg-muted/25 dark:bg-muted/20">
                    <span
                      className={cn(
                        "inline-flex min-w-7 shrink-0 items-center justify-center border-r px-1.5 py-0.5 font-mono text-[11px] leading-4 font-semibold tabular-nums",
                        quantity > 1
                          ? "border-primary/15 bg-secondary/90 text-secondary-foreground dark:border-primary/25"
                          : "border-border/65 bg-muted/75 text-muted-foreground",
                      )}
                    >
                      {quantity}
                      <span className="sr-only">{" × "}</span>
                    </span>
                    <span className="min-w-0 flex-1 px-2 py-0.5 break-words whitespace-normal text-xs leading-4 font-medium text-foreground/90">
                      {name}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <span className="text-xs text-muted-foreground/45 select-none">—</span>
          )
        },
      }) satisfies ColumnDef<AssetDeviceDTO>,
  ),
  {
    id: "management_ips",
    accessorFn: (row) => (row.management_ips ?? []).map((ip) => ip.address).join("\n"),
    header: "管理 IP",
    size: 175,
    minSize: 135,
    meta: {
      autoSizeText: (row) => (row.management_ips ?? []).map((ip) => ip.address)[0] ?? "",
      export: {
        enabled: true,
        label: "管理 IP",
        value: (row) => (row.management_ips ?? []).map((ip) => ip.address).join("\n"),
      },
    },
    cell: ({ row }) =>
      row.original.management_ips?.length ? (
        <ul className="space-y-1.5">
          {row.original.management_ips.map((ip) => {
            const isPrimary = ip.role === "primary_management"
            return (
              <li
                key={ip.role + ip.address}
                className="flex min-w-0"
                title={isPrimary ? "主管理 IP" : "备用管理 IP"}
              >
                <span
                  className={cn(
                    "inline-flex max-w-full items-stretch overflow-hidden rounded-md border",
                    isPrimary
                      ? "border-sky-500/25 bg-sky-500/[0.04] dark:border-sky-400/25 dark:bg-sky-400/[0.06]"
                      : "border-border/65 bg-muted/25 dark:bg-muted/20",
                  )}
                >
                  <span
                    className={cn(
                      "inline-flex shrink-0 items-center justify-center border-r px-1.5 py-0.5 font-sans text-[10px] leading-4 font-semibold",
                      isPrimary
                        ? "border-sky-500/20 bg-sky-500/12 text-sky-700 dark:border-sky-400/20 dark:bg-sky-400/15 dark:text-sky-300"
                        : "border-border/65 bg-muted/75 text-muted-foreground",
                    )}
                  >
                    {isPrimary ? "主" : "备"}
                  </span>
                  <span className="truncate px-2 py-0.5 font-mono text-xs leading-4 font-medium tabular-nums text-foreground">
                    {ip.address}
                  </span>
                </span>
              </li>
            )
          })}
        </ul>
      ) : (
        <span className="text-xs text-muted-foreground/45 select-none">—</span>
      ),
  },
]
