CREATE TABLE "credit_note_counters" (
	"financial_year" varchar(7) PRIMARY KEY,
	"last_number" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credit_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"number" varchar(16) NOT NULL UNIQUE,
	"financial_year" varchar(7) NOT NULL,
	"invoice_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"reason" text NOT NULL,
	"taxable_paise" integer NOT NULL,
	"non_taxable_paise" integer NOT NULL,
	"cgst_paise" integer NOT NULL,
	"sgst_paise" integer NOT NULL,
	"igst_paise" integer NOT NULL,
	"total_paise" integer NOT NULL,
	"settlement" varchar(10) NOT NULL,
	"vendor_recovery_paise" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_notes_amounts" CHECK ("taxable_paise" >= 0 and "non_taxable_paise" >= 0 and "total_paise" > 0
        and "vendor_recovery_paise" >= 0)
);
--> statement-breakpoint
ALTER TABLE "corporate_statement_items" ADD COLUMN "credit_note_id" uuid;--> statement-breakpoint
DROP INDEX "corporate_statement_items_booking_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "corporate_statement_items_booking_unique" ON "corporate_statement_items" ("booking_id") WHERE "kind" in ('trip', 'cancellation');--> statement-breakpoint
CREATE UNIQUE INDEX "corporate_statement_items_credit_note_unique" ON "corporate_statement_items" ("credit_note_id") WHERE "credit_note_id" is not null;--> statement-breakpoint
CREATE INDEX "credit_notes_invoice_idx" ON "credit_notes" ("invoice_id");--> statement-breakpoint
CREATE INDEX "credit_notes_issued_idx" ON "credit_notes" ("issued_at");--> statement-breakpoint
ALTER TABLE "corporate_statement_items" ADD CONSTRAINT "corporate_statement_items_credit_note_id_credit_notes_id_fkey" FOREIGN KEY ("credit_note_id") REFERENCES "credit_notes"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_invoice_id_invoices_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_booking_id_bookings_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;