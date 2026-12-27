import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/**
 * The fields that both people changed, with the other person's value, so saving never replaces it unseen.
 * `maybeOwn` is for after a save without an answer, when the other value may be this person's own.
 */
export function TheirChanges({ changes, maybeOwn }: { changes: { label: string; value: string }[]; maybeOwn: boolean }) {
  if (!changes.length) return null;
  const fields = changes.length === 1 ? "this field" : "these fields";
  return (
    <Alert role="status">
      <AlertTitle>{maybeOwn ? `The saved version differs in ${fields}` : `You both changed ${fields}`}</AlertTitle>
      <AlertDescription>
        <p>{maybeOwn ? "Saving replaces it with what you have here. Saved now:" : "Saving replaces the other person’s version with yours. Theirs:"}</p>
        <div role="group" aria-label={maybeOwn ? "The saved version" : "The other person’s version"} tabIndex={0} className="max-h-40 w-full overflow-y-auto">
          <dl className="space-y-1">
            {changes.map(({ label, value }) => (
              <div key={label}><dt className="inline font-medium text-foreground">{label}: </dt><dd className="inline break-words whitespace-pre-wrap">{value || "Empty"}</dd></div>
            ))}
          </dl>
        </div>
      </AlertDescription>
    </Alert>
  );
}
