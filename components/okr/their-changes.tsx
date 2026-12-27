import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/** The fields that both people changed, with the other person's value, so saving never replaces it unseen. */
export function TheirChanges({ changes }: { changes: { label: string; value: string }[] }) {
  if (!changes.length) return null;
  return (
    <Alert role="status">
      <AlertTitle>You both changed {changes.length === 1 ? "this field" : "these fields"}</AlertTitle>
      <AlertDescription>
        <p>Saving replaces the other person’s version with yours. Theirs:</p>
        <div role="group" aria-label="The other person’s version" tabIndex={0} className="max-h-40 w-full overflow-y-auto">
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
