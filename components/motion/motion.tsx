"use client"

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"

// Use the app's compact product mark, without the wordmark.
export function AppLoader({ mark, label }: { mark: ReactNode; label: string }) {
  return (
    <div data-app-loader="" role="status" className="grid min-h-dvh place-items-center bg-background">
      <span aria-hidden="true" data-brand-mark="" data-loader="spin" className="grid size-8 place-items-center">{mark}</span>
      <span className="sr-only">{label}</span>
    </div>
  )
}

export function PageSkeleton({ label, children }: { label: string; children: ReactNode }) {
  return <div role="status" data-page-loader="">
    <span className="sr-only">{label}</span>
    <div aria-hidden="true">{children}</div>
  </div>
}

// Put PageEnter inside the persistent shell, around the content only. `page` names the
// destination or record. Leave drawers, tabs, filters and searches out of it.
export function PageEnter({ page, children }: { page: string; children: ReactNode }) {
  return <div key={page} data-page-enter="">{children}</div>
}
// Tab content slides from the side it sits on. `order` is the tab's position. Put it inside the
// library's tab panel, not on it: some libraries cancel animation on the panel itself.
export function PanelEnter({ order, children }: { order: number; children: ReactNode }) {
  const [seen, setSeen] = useState({ order, from: "" })
  if (seen.order !== order) setSeen({ order, from: order < seen.order ? "back" : "forward" })
  // No motion on first show: the page or drawer is already moving.
  return <div key={order} data-panel-enter={seen.from || undefined}>{children}</div>
}
// The highlight that glides between destinations or tabs. Make it the first child of an
// element with data-slide-track and give it the selected item's own surface classes.
export function SlideMark({ className }: { className: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const mark = ref.current!, track = mark.parentElement!
    const place = () => {
      const on = [...track.querySelectorAll<HTMLElement>("[aria-current]:not([aria-current=false]),[aria-selected=true],[aria-pressed=true]")].find(e => e.offsetWidth)
      mark.hidden = !on
      if (!on) return
      const a = on.getBoundingClientRect(), b = track.getBoundingClientRect()
      Object.assign(mark.style, { width: a.width + "px", height: a.height + "px",
        transform: `translate(${a.left - b.left - track.clientLeft + track.scrollLeft}px, ${a.top - b.top - track.clientTop + track.scrollTop}px)` })
    }
    place()
    // The first placement does not glide in from the corner.
    const frame = requestAnimationFrame(() => { track.dataset.slideReady = "" })
    // While the container resizes, the mark follows its item exactly. A glide already under way continues.
    const follow = () => {
      if (mark.getAnimations().length) return place()
      mark.style.transition = "none"
      place()
      void mark.offsetWidth
      mark.style.transition = ""
    }
    const changes = new MutationObserver(place), size = new ResizeObserver(follow)
    changes.observe(track, { subtree: true, childList: true, attributeFilter: ["aria-current", "aria-selected", "aria-pressed"] })
    size.observe(track)
    return () => { cancelAnimationFrame(frame); changes.disconnect(); size.disconnect(); delete track.dataset.slideReady }
  }, [])
  return <span ref={ref} hidden aria-hidden="true" data-slide-mark="" className={className} />
}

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
