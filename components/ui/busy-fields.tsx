"use client"

import * as React from "react"
import { confirmDiscard, useLeaveGuard } from "../../lib/leave-guard"

const DialogState = React.createContext({ busy: false, closing: false })

export type GuardedProps = {
  /** While true, nothing closes the dialog, nothing in it can be edited and the page cannot be left. */
  busy?: boolean
  /** While true, every way of closing the dialog or leaving the page asks first. */
  unsaved?: boolean
}

/** What every dialog does around saving. The dialog itself only draws. */
export function useGuardedDialog({ busy = false, unsaved = false, open, onOpenChange }: GuardedProps & {
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  useLeaveGuard(Boolean(open) && busy, Boolean(open) && unsaved)
  return {
    state: { busy, closing: open === false },
    onOpenChange: (next: boolean) => {
      if (next || open === undefined) return onOpenChange?.(next)
      if (!open || busy) return
      if (unsaved) confirmDiscard(() => onOpenChange?.(false))
      else onOpenChange?.(false)
    },
  }
}

export const GuardedDialog = DialogState.Provider

/** The closing animation still shows the buttons, so a dialog that is closing ignores clicks and Enter. */
export const useClosing = () => React.useContext(DialogState).closing

/** Locks everything in a dialog while it saves. Focus waits on the dialog, then returns to where it was. */
export function BusyFields({ children }: { children: React.ReactNode }) {
  const { busy } = React.useContext(DialogState)
  const fields = React.useRef<HTMLFieldSetElement>(null)
  const last = React.useRef<HTMLElement | null>(null)
  const waiting = React.useRef(false)
  React.useLayoutEffect(() => {
    const dialog = fields.current!.parentElement!
    const active = document.activeElement
    if (busy && last.current && (active === last.current || active === document.body)) {
      waiting.current = true
      dialog.focus({ preventScroll: true })
    } else if (!busy && waiting.current) {
      waiting.current = false
      if (dialog.dataset.state === "open" && (active === dialog || active === document.body)) last.current?.focus({ preventScroll: true })
    }
  }, [busy])
  return (
    <fieldset
      ref={fields}
      role="none"
      disabled={busy}
      className="contents disabled:pointer-events-none"
      onFocusCapture={(event) => { last.current = event.target as HTMLElement }}
    >
      {children}
    </fieldset>
  )
}
