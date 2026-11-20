import { useState } from "react"
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"

export function useDraftSwitch(dirty: boolean, saving: boolean, save: () => Promise<boolean>) {
  useUnsavedChanges(dirty)
  const [next, setNext] = useState<(() => void) | null>(null)

  function request(action: () => void) {
    if (saving) return
    if (dirty) setNext(() => action)
    else action()
  }

  function finish() {
    setNext(null)
    next?.()
  }

  return {
    request,
    dialog: (
      <AlertDialog
        open={next !== null}
        onOpenChange={(open) => {
          if (!open && !saving) setNext(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>保存当前修改后切换？</AlertDialogTitle>
            <AlertDialogDescription>放弃修改将丢失当前记录尚未保存的内容。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button disabled={saving} variant="outline" onClick={() => setNext(null)}>
              继续编辑
            </Button>
            <Button disabled={saving} variant="destructive" onClick={finish}>
              放弃修改并切换
            </Button>
            <Button
              disabled={saving}
              onClick={async () => {
                if (await save()) finish()
                else setNext(null)
              }}
            >
              {saving ? "保存中…" : "保存并切换"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    ),
  }
}
