"use client";

import { useRef, type ReactNode } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** One short form in a dialog. The page owns the values, so closing it never loses what was typed. */
export function FormDialog({ open, title, description, submitLabel, busy, canSubmit = true, error, onSubmit, onClose, children }: {
  open: boolean;
  title: string;
  description: ReactNode;
  submitLabel: string;
  busy: boolean;
  canSubmit?: boolean;
  error?: string;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const opener = useRef<HTMLElement | null>(null);
  return (
    <Dialog busy={busy} open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto"
        onOpenAutoFocus={() => { opener.current = document.activeElement as HTMLElement | null; }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // Saving can remove the button that opened this, so the page heading is the fallback.
          const button = opener.current;
          const heading = document.querySelector<HTMLElement>("main h1");
          if (button?.isConnected && button !== document.body && !button.matches(":disabled")) button.focus();
          else if (heading) { heading.tabIndex = -1; heading.style.outline = "none"; heading.focus(); }
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); if (open && !busy && canSubmit) onSubmit(); }}>
          {children}
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          <DialogFooter>
            <DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose>
            <Button type="submit" disabled={busy || !canSubmit}>{busy ? "Saving…" : submitLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
