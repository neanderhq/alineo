"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { showQuestionWith } from "@/lib/leave-guard";
import { returnFocusTo } from "./return-focus";

/** The one question before typed entries are lost, whichever way the person was leaving, and why a saving page stays. */
export function LeaveQuestion() {
  const [open, setOpen] = useState(false);
  const [held, setHeld] = useState<string | false>(false);
  const discard = useRef<() => void>(() => undefined);
  const discarding = useRef(false);
  const kept = useRef<HTMLElement | null>(null);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => showQuestionWith((onDiscard) => {
    discard.current = onDiscard;
    discarding.current = false;
    // Back can be pressed again while the question is open. Its own buttons are not where the person was.
    if (!content.current?.contains(document.activeElement)) kept.current = document.activeElement as HTMLElement | null;
    setOpen(true);
  }, setHeld), []);

  return (
    <>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent ref={content} onCloseAutoFocus={(event) => { event.preventDefault(); if (!discarding.current) returnFocusTo(kept.current); }}>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>What you entered here is not saved and will be lost.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <Button variant="destructive" onClick={() => { discarding.current = true; setOpen(false); discard.current(); }}>Discard changes</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {held && createPortal(
        <p role="alert" data-content-enter="" className="pointer-events-none fixed inset-x-4 top-4 z-[60] mx-auto w-fit max-w-md rounded-lg border bg-card px-4 py-3 text-sm text-card-foreground shadow-lg">
          Still {held}. This page stays open until it finishes, so you can see the result.
        </p>, document.body)}
    </>
  );
}
