ALTER TYPE "booking_status" ADD VALUE 'pending_approval' BEFORE 'pending_payment';--> statement-breakpoint
CREATE TABLE "corporate_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"code" varchar(20) NOT NULL UNIQUE,
	"name" varchar(150) NOT NULL,
	"legal_name" varchar(200) NOT NULL,
	"gstin" varchar(15),
	"billing_address" text NOT NULL,
	"billing_state" varchar(100) NOT NULL,
	"billing_email" varchar(255) NOT NULL,
	"contact_name" varchar(150) NOT NULL,
	"contact_mobile" varchar(20) NOT NULL,
	"payment_terms" varchar(10) DEFAULT 'prepaid' NOT NULL,
	"credit_limit_paise" integer DEFAULT 0 NOT NULL,
	"credit_days" integer DEFAULT 30 NOT NULL,
	"discount_bp" integer DEFAULT 0 NOT NULL,
	"approval_required" boolean DEFAULT false NOT NULL,
	"cost_centers" jsonb DEFAULT '[]' NOT NULL,
	"cost_center_required" boolean DEFAULT false NOT NULL,
	"status" varchar(10) DEFAULT 'active' NOT NULL,
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "corporate_accounts_values" CHECK ("credit_limit_paise" >= 0 and "credit_days" between 0 and 180
        and "discount_bp" between 0 and 10000
        and "payment_terms" in ('prepaid', 'postpaid')
        and "status" in ('active', 'suspended'))
);
--> statement-breakpoint
CREATE TABLE "corporate_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"account_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" varchar(10) DEFAULT 'employee' NOT NULL,
	"employee_code" varchar(50),
	"default_cost_center" varchar(100),
	"status" varchar(10) DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "corporate_statement_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"statement_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"kind" varchar(15) NOT NULL,
	"invoice_id" uuid,
	"amount_paise" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "corporate_statements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"number" varchar(20) NOT NULL UNIQUE,
	"account_id" uuid NOT NULL,
	"period_from" varchar(10) NOT NULL,
	"period_to" varchar(10) NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"total_paise" integer NOT NULL,
	"paid_paise" integer DEFAULT 0 NOT NULL,
	"status" varchar(10) DEFAULT 'issued' NOT NULL,
	"payments" jsonb DEFAULT '[]' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "statement_counters" (
	"financial_year" varchar(7) PRIMARY KEY,
	"last_number" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "corporate_account_id" uuid;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "postpaid" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "cost_center" varchar(100);--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "booked_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "approved_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pricing_rules" ADD COLUMN "corporate_account_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "corporate_members_unique" ON "corporate_members" ("account_id","user_id");--> statement-breakpoint
CREATE INDEX "corporate_members_user_idx" ON "corporate_members" ("user_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "corporate_statement_items_booking_unique" ON "corporate_statement_items" ("booking_id");--> statement-breakpoint
CREATE INDEX "corporate_statements_account_idx" ON "corporate_statements" ("account_id","issued_at");--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_corporate_account_id_corporate_accounts_id_fkey" FOREIGN KEY ("corporate_account_id") REFERENCES "corporate_accounts"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_booked_by_user_id_users_id_fkey" FOREIGN KEY ("booked_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_approved_by_user_id_users_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "corporate_accounts" ADD CONSTRAINT "corporate_accounts_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "corporate_members" ADD CONSTRAINT "corporate_members_account_id_corporate_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "corporate_accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "corporate_members" ADD CONSTRAINT "corporate_members_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "corporate_statement_items" ADD CONSTRAINT "corporate_statement_items_HFDMQmOUuMA3_fkey" FOREIGN KEY ("statement_id") REFERENCES "corporate_statements"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "corporate_statement_items" ADD CONSTRAINT "corporate_statement_items_booking_id_bookings_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "corporate_statement_items" ADD CONSTRAINT "corporate_statement_items_invoice_id_invoices_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "corporate_statements" ADD CONSTRAINT "corporate_statements_account_id_corporate_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "corporate_accounts"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "corporate_statements" ADD CONSTRAINT "corporate_statements_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "pricing_rules" ADD CONSTRAINT "pricing_rules_corporate_account_id_corporate_accounts_id_fkey" FOREIGN KEY ("corporate_account_id") REFERENCES "corporate_accounts"("id") ON DELETE RESTRICT;