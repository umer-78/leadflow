ALTER TABLE "organizations" ADD COLUMN "calendar_token" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_calendar_token_unique" UNIQUE("calendar_token");