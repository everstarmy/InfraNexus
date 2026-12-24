import { createPortal } from "react-dom"
import { BarcodeFormat, QRCodeWriter } from "@zxing/library"
import { Printer } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

export interface LabelItem {
  id: string
  label: string
  code: string
  connector: string
  status: string
}

function Tag({ item }: { item: LabelItem }) {
  const m = new QRCodeWriter().encode(item.code, BarcodeFormat.QR_CODE, 1, 1, new Map())
  const size = m.getWidth()
  let path = ""
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) if (m.get(x, y)) path += "M" + x + " " + y + "h1v1h-1z"
  return (
    <div className="flex break-inside-avoid items-center gap-2 border p-2">
      <svg
        aria-label={item.code}
        role="img"
        viewBox={"0 0 " + size + " " + size}
        className="size-28 shrink-0"
        shapeRendering="crispEdges"
      >
        <rect width={size} height={size} fill="white" />
        <path d={path} fill="black" />
      </svg>
      <div className="min-w-0 space-y-2 break-all">
        <strong>{item.label}</strong>
        <p className="text-sm">{item.connector}</p>
        <p className="font-mono text-xs">{item.code}</p>
      </div>
    </div>
  )
}

export default function PrintTagsDialog({
  items,
  close,
}: {
  items: LabelItem[]
  close: () => void
}) {
  const tags = (
    <div className="grid grid-cols-12 gap-2">
      {items.map((item) => (
        <div className="col-span-12 print:col-span-6" key={item.id}>
          <Tag item={item} />
        </div>
      ))}
    </div>
  )
  return (
    <>
      <Dialog
        open
        onOpenChange={(v) => {
          if (!v) close()
        }}
      >
        <DialogContent className="max-h-[90svh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>标签预览</DialogTitle>
            <DialogDescription>共 {items.length} 张，打印后请扫描核对实物。</DialogDescription>
          </DialogHeader>
          <Button onClick={() => window.print()}>
            <Printer />
            打印标签
          </Button>
          {tags}
        </DialogContent>
      </Dialog>
      {createPortal(
        <div id="cabling-print" className="hidden print:block">
          <style>
            {
              "@media print {body > :not(#cabling-print){display:none!important}html,body{height:auto!important;overflow:visible!important}}"
            }
          </style>
          {tags}
        </div>,
        document.body,
      )}
    </>
  )
}
