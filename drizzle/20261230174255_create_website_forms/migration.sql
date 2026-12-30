CREATE TABLE "enquiries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"reference" varchar(20) NOT NULL UNIQUE,
	"type" varchar(20) NOT NULL,
	"full_name" varchar(150) NOT NULL,
	"mobile" varchar(20) NOT NULL,
	"email" varchar(255) NOT NULL,
	"booking_reference" varchar(20),
	"subject" varchar(200) NOT NULL,
	"message" text NOT NULL,
	"attachment" jsonb,
	"status" varchar(12) DEFAULT 'new' NOT NULL,
	"notes" text,
	"handled_by" uuid,
	"resolved_at" timestamp with time zone,
	"consent_at" timestamp with time zone NOT NULL,
	"ip_address" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"reference" varchar(20) NOT NULL UNIQUE,
	"job_id" uuid,
	"full_name" varchar(150) NOT NULL,
	"email" varchar(255) NOT NULL,
	"mobile" varchar(20) NOT NULL,
	"experience" varchar(80) NOT NULL,
	"current_location" varchar(120) NOT NULL,
	"cover_letter" text,
	"linkedin_url" varchar(300),
	"portfolio_url" varchar(300),
	"resume" jsonb NOT NULL,
	"status" varchar(12) DEFAULT 'new' NOT NULL,
	"notes" text,
	"consent_at" timestamp with time zone NOT NULL,
	"ip_address" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" varchar(120) NOT NULL UNIQUE,
	"title" varchar(150) NOT NULL,
	"department" varchar(80) NOT NULL,
	"location" varchar(120) NOT NULL,
	"employment_type" varchar(20) NOT NULL,
	"experience" varchar(80),
	"description" text DEFAULT '' NOT NULL,
	"responsibilities" text DEFAULT '' NOT NULL,
	"requirements" text DEFAULT '' NOT NULL,
	"qualifications" text DEFAULT '' NOT NULL,
	"skills" text[] DEFAULT '{}'::text[] NOT NULL,
	"salary_range" varchar(80),
	"deadline" date,
	"status" varchar(10) DEFAULT 'draft' NOT NULL,
	"apply_url" varchar(500),
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendor_applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"reference" varchar(20) NOT NULL UNIQUE,
	"company_name" varchar(200) NOT NULL,
	"contact_person" varchar(150) NOT NULL,
	"mobile" varchar(20) NOT NULL,
	"email" varchar(255) NOT NULL,
	"business_type" varchar(40) NOT NULL,
	"address" text NOT NULL,
	"city" varchar(100) NOT NULL,
	"state" varchar(100) NOT NULL,
	"pincode" varchar(6) NOT NULL,
	"website" varchar(300),
	"business" jsonb NOT NULL,
	"fleet" jsonb DEFAULT '[]' NOT NULL,
	"documents" jsonb DEFAULT '[]' NOT NULL,
	"about" jsonb DEFAULT '{}' NOT NULL,
	"status" varchar(12) DEFAULT 'new' NOT NULL,
	"notes" text,
	"vendor_id" uuid,
	"handled_by" uuid,
	"consent_at" timestamp with time zone NOT NULL,
	"ip_address" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "enquiries_status_idx" ON "enquiries" ("status","created_at");--> statement-breakpoint
CREATE INDEX "job_applications_job_idx" ON "job_applications" ("job_id","created_at");--> statement-breakpoint
CREATE INDEX "job_applications_status_idx" ON "job_applications" ("status","created_at");--> statement-breakpoint
CREATE INDEX "vendor_applications_status_idx" ON "vendor_applications" ("status","created_at");--> statement-breakpoint
CREATE INDEX "vendor_applications_mobile_idx" ON "vendor_applications" ("mobile");--> statement-breakpoint
ALTER TABLE "enquiries" ADD CONSTRAINT "enquiries_handled_by_users_id_fkey" FOREIGN KEY ("handled_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_job_id_jobs_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "vendor_applications" ADD CONSTRAINT "vendor_applications_vendor_id_vendors_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "vendor_applications" ADD CONSTRAINT "vendor_applications_handled_by_users_id_fkey" FOREIGN KEY ("handled_by") REFERENCES "users"("id") ON DELETE SET NULL;