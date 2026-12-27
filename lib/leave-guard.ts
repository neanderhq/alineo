import { useEffect } from "react";

/** One form that must not be left silently: held while it saves, asked about while it has unsaved entries. */
type Guard = { saving: boolean };
const guards = new Set<Guard>();
/** The guarded page's own place in the history, to put back if Back has already moved on. */
let here = { path: "", url: "", state: null as unknown };

type Ask = (discard: () => void) => void;
const discardAtOnce: Ask = (discard) => discard();
let ask = discardAtOnce;

/** The app shows one question for every form. It calls `discard` only when the person chose to lose their entries. */
export const confirmDiscard: Ask = (discard) => ask(discard);
export function showQuestionWith(question: Ask) {
  ask = question;
  return () => { ask = discardAtOnce; };
}

/** Lets the page go without a question, for a move the app has already decided on. */
export const releaseGuards = () => guards.clear();

/** Runs `leave` now, after the question, or not at all while something saves. */
export function tryToLeave(leave: () => void) {
  if ([...guards].some((guard) => guard.saving)) return;
  if (!guards.size) return leave();
  confirmDiscard(() => { releaseGuards(); leave(); });
}

export function useLeaveGuard(saving: boolean, unsaved: boolean) {
  useEffect(() => {
    if (!saving && !unsaved) return;
    const guard = { saving };
    here = { path: window.location.pathname, url: window.location.href, state: window.history.state };
    guards.add(guard);
    return () => { guards.delete(guard); };
  }, [saving, unsaved]);
}

type TraverseEvent = Event & { navigationType: string; destination: { url: string; index: number } };
type Navigation = EventTarget & { currentEntry: { index: number } | null };

// These run in the order they were added, so instrumentation-client.ts loads this file before the router starts.
if (typeof window !== "undefined") {
  const { navigation } = window as Window & { navigation?: Navigation };
  // Stops Back before anything moves. The browser allows this once per click or key press.
  navigation?.addEventListener("navigate", (event) => {
    const { navigationType, destination } = event as TraverseEvent;
    if (!guards.size || navigationType !== "traverse") return;
    here = { path: window.location.pathname, url: window.location.href, state: window.history.state };
    if (!event.cancelable || new URL(destination.url).pathname === here.path) return;
    event.preventDefault();
    const steps = destination.index - (navigation.currentEntry?.index ?? 0);
    tryToLeave(() => window.history.go(steps || -1));
  });
  // Otherwise the address has already changed: put it back before the router sees it.
  window.addEventListener("popstate", (event) => {
    if (!guards.size || window.location.pathname === here.path) return;
    event.stopImmediatePropagation();
    window.history.pushState(here.state, "", here.url);
    tryToLeave(() => window.history.back());
  });
  document.addEventListener("click", (event) => {
    if (!guards.size || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (!link || link.hasAttribute("download") || link.target === "_blank" || link.pathname === window.location.pathname) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // The link may have been in a menu that has closed since.
    tryToLeave(() => { if (link.isConnected) link.click(); else window.location.assign(link.href); });
  }, true);
  window.addEventListener("beforeunload", (event) => { if (guards.size) event.preventDefault(); });
}
