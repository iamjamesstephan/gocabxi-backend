CREATE TABLE "final_fares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"booking_id" uuid NOT NULL UNIQUE,
	"booked_total_paise" integer NOT NULL,
	"extras" jsonb NOT NULL,
	"extras_tax_paise" integer NOT NULL,
	"total_paise" integer NOT NULL,
	"tax_rate_bp" integer NOT NULL,
	"basis" jsonb NOT NULL,
	"waived" text[] DEFAULT '{}'::text[] NOT NULL,
	"adjustment_paise" integer DEFAULT 0 NOT NULL,
	"adjustment_reason" text,
	"adjusted_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invoice_counters" (
	"financial_year" varchar(7) PRIMARY KEY,
	"last_number" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"number" varchar(16) NOT NULL UNIQUE,
	"financial_year" varchar(7) NOT NULL,
	"booking_id" uuid NOT NULL UNIQUE,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"supplier" jsonb NOT NULL,
	"customer" jsonb NOT NULL,
	"place_of_supply" varchar(100) NOT NULL,
	"inter_state" boolean NOT NULL,
	"sac" varchar(10) NOT NULL,
	"lines" jsonb NOT NULL,
	"taxable_paise" integer NOT NULL,
	"non_taxable_paise" integer NOT NULL,
	"gst_rate_bp" integer NOT NULL,
	"cgst_paise" integer NOT NULL,
	"sgst_paise" integer NOT NULL,
	"igst_paise" integer NOT NULL,
	"total_paise" integer NOT NULL,
	"paid_paise" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "purpose" varchar(20) DEFAULT 'booking' NOT NULL;--> statement-breakpoint
CREATE INDEX "invoices_issued_idx" ON "invoices" ("issued_at");--> statement-breakpoint
ALTER TABLE "final_fares" ADD CONSTRAINT "final_fares_booking_id_bookings_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "final_fares" ADD CONSTRAINT "final_fares_adjusted_by_users_id_fkey" FOREIGN KEY ("adjusted_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_booking_id_bookings_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT;