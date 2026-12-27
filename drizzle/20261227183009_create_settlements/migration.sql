CREATE TYPE "earning_status" AS ENUM('pending', 'on_hold', 'in_settlement', 'settled');--> statement-breakpoint
CREATE TYPE "settlement_status" AS ENUM('draft', 'approved', 'paid', 'cancelled');--> statement-breakpoint
CREATE TABLE "vendor_earnings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"booking_id" uuid NOT NULL UNIQUE,
	"vendor_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"fare_paise" integer NOT NULL,
	"reimbursements_paise" integer NOT NULL,
	"commission_paise" integer NOT NULL,
	"payout_paise" integer NOT NULL,
	"terms" jsonb,
	"status" "earning_status" DEFAULT 'pending'::"earning_status" NOT NULL,
	"settlement_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendor_settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"reference" varchar(20) NOT NULL UNIQUE,
	"vendor_id" uuid NOT NULL,
	"up_to" timestamp with time zone NOT NULL,
	"earnings_count" integer NOT NULL,
	"payout_paise" integer NOT NULL,
	"bank" jsonb,
	"status" "settlement_status" DEFAULT 'draft'::"settlement_status" NOT NULL,
	"created_by" uuid,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"paid_by" uuid,
	"paid_at" timestamp with time zone,
	"payment_reference" varchar(64),
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "vendor_earnings_vendor_idx" ON "vendor_earnings" ("vendor_id","status");--> statement-breakpoint
CREATE INDEX "vendor_earnings_settlement_idx" ON "vendor_earnings" ("settlement_id");--> statement-breakpoint
CREATE INDEX "vendor_settlements_vendor_idx" ON "vendor_settlements" ("vendor_id","status");--> statement-breakpoint
ALTER TABLE "vendor_earnings" ADD CONSTRAINT "vendor_earnings_booking_id_bookings_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "vendor_earnings" ADD CONSTRAINT "vendor_earnings_vendor_id_vendors_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "vendor_earnings" ADD CONSTRAINT "vendor_earnings_invoice_id_invoices_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "vendor_settlements" ADD CONSTRAINT "vendor_settlements_vendor_id_vendors_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "vendor_settlements" ADD CONSTRAINT "vendor_settlements_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "vendor_settlements" ADD CONSTRAINT "vendor_settlements_approved_by_users_id_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "vendor_settlements" ADD CONSTRAINT "vendor_settlements_paid_by_users_id_fkey" FOREIGN KEY ("paid_by") REFERENCES "users"("id") ON DELETE SET NULL;