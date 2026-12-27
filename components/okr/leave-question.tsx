"use client";

import { useEffect, useRef, useState } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { showQuestionWith } from "@/lib/leave-guard";

/** The one question before typed entries are lost, whichever way the person was leaving. */
export function LeaveQuestion() {
  const [open, setOpen] = useState(false);
  const discard = useRef<() => void>(() => undefined);
  const kept = useRef<HTMLElement | null>(null);
  useEffect(() => showQuestionWith((onDiscard) => {
    discard.current = onDiscard;
    kept.current = document.activeElement as HTMLElement | null;
    setOpen(true);
  }), []);

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogContent onCloseAutoFocus={(event) => { event.preventDefault(); kept.current?.focus(); }}>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
          <AlertDialogDescription>What you entered here is not saved and will be lost.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <Button variant="destructive" onClick={() => { kept.current = null; setOpen(false); discard.current(); }}>Discard changes</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
