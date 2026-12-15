ALTER TABLE "key_results" ADD COLUMN "archived_with_objective" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- The legacy cascade wrote the same timestamp to the goal and its active results.
-- Require an audited goal archive and exclude standalone archive history because
-- independently archived results may share the same millisecond.
UPDATE "key_results" AS result
SET "archived_with_objective" = true
FROM "objectives" AS goal
WHERE result."objective_id" = goal."id"
  AND result."company_id" = goal."company_id"
  AND result."archived_at" = goal."archived_at"
  AND EXISTS (
    SELECT 1 FROM "audit_logs" AS audit
    WHERE audit."company_id" = goal."company_id"
      AND audit."entity_type" = 'objective'
      AND audit."entity_id" = CAST(goal."id" AS text)
      AND audit."action" = 'objective_archived'
  )
  AND NOT EXISTS (
    SELECT 1 FROM "audit_logs" AS audit
    WHERE audit."company_id" = result."company_id"
      AND audit."entity_type" = 'key_result'
      AND audit."entity_id" = CAST(result."id" AS text)
      AND audit."action" = 'key_result_archived'
  );
