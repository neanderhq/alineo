"use client"

import * as React from "react"

export const BusyContext = React.createContext(false)

/** Locks everything in a dialog while it saves. Focus waits on the dialog, then returns to where it was. */
export function BusyFields({ children }: { children: React.ReactNode }) {
  const busy = React.useContext(BusyContext)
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

/** Ignores every way of closing a dialog while it saves. */
export function keepOpenWhile(busy: boolean, onOpenChange?: (open: boolean) => void) {
  return (open: boolean) => { if (open || !busy) onOpenChange?.(open) }
}
