CREATE TABLE "platform_settings" (
	"key" varchar(100) PRIMARY KEY,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "pricing_rules" ALTER COLUMN "night_start" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "pricing_rules" ALTER COLUMN "night_start" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "pricing_rules" ALTER COLUMN "night_end" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "pricing_rules" ALTER COLUMN "night_end" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "pricing_rules" ALTER COLUMN "tax_rate_bp" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "pricing_rules" ALTER COLUMN "tax_rate_bp" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "pricing_rules" DROP CONSTRAINT "pricing_rules_tax_rate_range", ADD CONSTRAINT "pricing_rules_tax_rate_range" CHECK ("tax_rate_bp" is null or "tax_rate_bp" between 0 and 10000);--> statement-breakpoint
-- Hand-written: rules still on the old built-in defaults now follow the
-- platform settings; values chosen differently stay as rule overrides.
UPDATE "pricing_rules" SET "tax_rate_bp" = NULL WHERE "tax_rate_bp" = 500;--> statement-breakpoint
UPDATE "pricing_rules" SET "night_start" = NULL, "night_end" = NULL
  WHERE "night_start" = '22:00' AND "night_end" = '06:00';
