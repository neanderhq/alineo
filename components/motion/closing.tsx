"use client";

import { Fragment, useEffect, useState, type ReactNode } from "react";

// For an overlay whose parent mounts it only while there is something to show. `value` going back to
// null closes the overlay; it unmounts once the exit has played. Each new value starts fresh.
const EXIT_MS = 240
export function KeepWhileClosing<T>({ value, children }: { value: T | null; children: (value: T, open: boolean) => ReactNode }) {
  const [shown, setShown] = useState({ value, id: 0 })
  if (value !== null && value !== shown.value) setShown({ value, id: shown.id + 1 })
  useEffect(() => {
    if (value !== null) return
    const timer = window.setTimeout(() => setShown(current => ({ ...current, value: null })), EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [value])
  return shown.value === null ? null : <Fragment key={shown.id}>{children(shown.value, value !== null)}</Fragment>
}
// The last thing an overlay was about, so its text does not blank while it closes.
export function useLast<T>(value: T | null) {
  const [last, setLast] = useState(value)
  if (value !== null && value !== last) setLast(value)
  return value ?? last
}
