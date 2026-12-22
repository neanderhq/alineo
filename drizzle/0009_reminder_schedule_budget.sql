CREATE TABLE "reminder_schedule_attempts" (
	"company_id" uuid NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"attempted_at" timestamp with time zone DEFAULT statement_timestamp() NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	CONSTRAINT "reminder_schedule_attempts_company_id_scheduled_for_pk" PRIMARY KEY("company_id","scheduled_for")
);
