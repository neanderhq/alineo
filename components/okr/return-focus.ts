/** Focuses the control a dialog was opened from. If it is gone or off, the page heading (or the form still open) takes it. */
export function returnFocusTo(control: HTMLElement | null) {
  if (control?.isConnected && control !== document.body && !control.matches(":disabled")) control.focus();
  if (control && document.activeElement === control && control !== document.body) return;
  const place = [...document.querySelectorAll<HTMLElement>("[role=dialog][data-state=open]")].at(-1)
    ?? document.querySelector<HTMLElement>("main h1");
  if (!place) return;
  place.tabIndex = -1;
  place.style.outline = "none";
  place.focus();
}
