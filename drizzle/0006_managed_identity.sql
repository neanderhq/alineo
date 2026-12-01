ALTER TABLE "user" ADD COLUMN "managed_uid" text;--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_managed_uid_unique" UNIQUE("managed_uid");