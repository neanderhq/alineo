import { useEffect } from "react";

/** One form that must not be left silently: held while it saves, asked about while it has unsaved entries. */
type Guard = { saving: string | false };
const guards = new Set<Guard>();
/** Every guard whose form is still on the page, even while `guards` lets a move through. */
const mounted = new Set<Guard>();
/** The save that last stopped the person from leaving. */
let holding: Guard | undefined;
/** The guarded page's own place in the history, to put back if Back has already moved on. */
let here = { path: "", url: "", state: null as unknown };

type Ask = (discard: () => void) => void;
type ShowHeld = (saving: string | false) => void;
const discardAtOnce: Ask = (discard) => discard();
let ask = discardAtOnce;
let showHeld: ShowHeld = () => undefined;

/** The app shows one question for every form. It calls `discard` only when the person chose to lose their entries. */
export const confirmDiscard: Ask = (discard) => ask(discard);
/** `held` hears what is still running when it stops the person from leaving, and false once it has finished. */
export function showQuestionWith(question: Ask, held: ShowHeld) {
  ask = question;
  showHeld = held;
  return () => { ask = discardAtOnce; showHeld = () => undefined; };
}

/** Lets the page go without a question. Call it right before a reload or a move that cannot be refused. */
export const releaseGuards = () => guards.clear();

/**
 * Runs `start` now, after the question, or not at all while something saves. The guards stay on, because what it
 * starts can still be cancelled or refused.
 */
export function askBefore(start: () => void) {
  holding = [...guards].find((guard) => guard.saving);
  if (holding) return showHeld(holding.saving);
  if (guards.size) confirmDiscard(start);
  else start();
}

/** Asks, then lets one move through. If the person is still on the page after it, the guards come back. */
function moveAway(move: () => void) {
  askBefore(() => {
    const from = window.location.pathname;
    releaseGuards();
    move();
    window.setTimeout(() => { if (window.location.pathname === from) for (const guard of mounted) guards.add(guard); }, 1000);
  });
}

/** `saving` can name the work, as in "importing goals", for the notice that explains why the page is held. */
export function useLeaveGuard(saving: boolean | string, unsaved: boolean) {
  useEffect(() => {
    if (!saving && !unsaved) return;
    const guard: Guard = { saving: saving === true ? "saving" : saving };
    here = { path: window.location.pathname, url: window.location.href, state: window.history.state };
    guards.add(guard);
    mounted.add(guard);
    return () => {
      guards.delete(guard);
      mounted.delete(guard);
      if (holding === guard) { holding = undefined; showHeld(false); }
    };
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
    moveAway(() => window.history.go(steps || -1));
  });
  // Otherwise the address has already changed: put it back before the router sees it.
  window.addEventListener("popstate", (event) => {
    if (!guards.size || window.location.pathname === here.path) return;
    event.stopImmediatePropagation();
    window.history.pushState(here.state, "", here.url);
    moveAway(() => window.history.back());
  });
  document.addEventListener("click", (event) => {
    if (!guards.size || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (!link || link.hasAttribute("download") || link.target === "_blank" || link.pathname === window.location.pathname) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // The link may have been in a menu that has closed since.
    moveAway(() => { if (link.isConnected) link.click(); else window.location.assign(link.href); });
  }, true);
  window.addEventListener("beforeunload", (event) => { if (guards.size) event.preventDefault(); });
}
