ALTER TABLE "key_results" ADD COLUMN "archived_with_objective" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- A portable backup supplies its own history, since the destination may retain
-- events from a different point in time. The migration uses the live audit log.
CREATE FUNCTION backfill_legacy_key_result_archives(
  result_ids uuid[] DEFAULT NULL,
  backup_audit jsonb DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
  WITH archive_events AS NOT MATERIALIZED (
    SELECT id, company_id, entity_type, entity_id, action, created_at
    FROM audit_logs
    WHERE backup_audit IS NULL
    UNION ALL
    SELECT id, "companyId", "entityType", "entityId", action, "createdAt"
    FROM jsonb_to_recordset(backup_audit) AS event(
      id uuid, "companyId" uuid, "entityType" varchar, "entityId" text, action varchar, "createdAt" timestamptz
    )
  )
  UPDATE key_results AS result
  SET archived_with_objective = true
  FROM objectives AS goal
  WHERE result.objective_id = goal.id
    AND result.company_id = goal.company_id
    AND (result_ids IS NULL OR result.id = ANY(result_ids))
    AND result.archived_at <= goal.archived_at
    -- An explicit result restore locks an archived result under an active
    -- goal. Legacy goal restore cleared every child, so that archived row
    -- needed a standalone archive. Only pair the events when there is a
    -- single plausible standalone archive and the starts are distinct.
    AND NOT EXISTS (
      SELECT 1 FROM archive_events AS standalone
      WHERE standalone.company_id = result.company_id
        AND standalone.entity_type = 'key_result'
        AND standalone.entity_id = result.id::text
        AND standalone.action = 'key_result_archived'
        AND (standalone.created_at IS NULL
          OR standalone.created_at < result.archived_at + interval '1 millisecond')
        AND NOT (
          standalone.created_at IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM archive_events AS reopened
            WHERE reopened.company_id = standalone.company_id
              AND reopened.entity_type = standalone.entity_type
              AND reopened.entity_id = standalone.entity_id
              AND reopened.action = 'key_result_restored'
              AND reopened.created_at >= date_trunc('milliseconds', standalone.created_at) + interval '1 millisecond'
              AND reopened.created_at < result.archived_at
          )
          AND NOT EXISTS (
            SELECT 1 FROM archive_events AS other
            WHERE other.company_id = standalone.company_id
              AND other.entity_type = standalone.entity_type
              AND other.entity_id = standalone.entity_id
              AND other.action = standalone.action
              AND other.id <> standalone.id
              AND (other.created_at IS NULL
                OR other.created_at < result.archived_at + interval '1 millisecond')
          )
        )
    )
    AND EXISTS (
      SELECT 1 FROM archive_events AS first_archive
      WHERE first_archive.company_id = goal.company_id
        AND first_archive.entity_type = 'objective'
        AND first_archive.entity_id = goal.id::text
        AND first_archive.action = 'objective_archived'
        -- Audit timestamps come from PostgreSQL's transaction start. The
        -- application's archive timestamps have millisecond precision.
        AND first_archive.created_at < result.archived_at + interval '1 millisecond'
        -- Matching writes can follow a restore that started after the
        -- archive transaction. Different write times need retry evidence
        -- from the current archive period.
        AND (
          result.archived_at = goal.archived_at
          OR EXISTS (
            -- The retry can start before the cascade writes its timestamp
            -- while waiting for the cycle lock. Require two distinguishable
            -- archive starts after the last restore in this period.
            SELECT 1 FROM archive_events AS retry
            WHERE retry.company_id = first_archive.company_id
              AND retry.entity_type = first_archive.entity_type
              AND retry.entity_id = first_archive.entity_id
              AND retry.action = first_archive.action
              AND retry.id <> first_archive.id
              AND retry.created_at >= first_archive.created_at
              AND retry.created_at < goal.archived_at + interval '1 millisecond'
              AND NOT EXISTS (
                SELECT 1 FROM archive_events AS reopened
                WHERE reopened.company_id = first_archive.company_id
                  AND reopened.entity_type = first_archive.entity_type
                  AND reopened.entity_id = first_archive.entity_id
                  AND reopened.action = 'objective_restored'
                  -- An earlier backup import may have retained newer audit
                  -- events unrelated to the currently stored archive.
                  AND (reopened.created_at IS NULL OR (
                    reopened.created_at >= date_trunc('milliseconds', first_archive.created_at)
                    AND reopened.created_at < goal.archived_at + interval '1 millisecond'
                  ))
              )
          )
        )
    );
$$;
--> statement-breakpoint
SELECT backfill_legacy_key_result_archives();
