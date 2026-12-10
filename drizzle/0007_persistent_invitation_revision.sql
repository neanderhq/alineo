ALTER TABLE "company_memberships" ADD COLUMN "invitation_revision" uuid DEFAULT gen_random_uuid() NOT NULL;
--> statement-breakpoint
CREATE FUNCTION refresh_membership_invitation_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.invitation_revision = OLD.invitation_revision AND NEW IS DISTINCT FROM OLD THEN
    NEW.invitation_revision := gen_random_uuid();
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER company_memberships_invitation_revision
BEFORE UPDATE ON "company_memberships"
FOR EACH ROW EXECUTE FUNCTION refresh_membership_invitation_revision();
