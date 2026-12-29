CREATE TABLE "coupon_redemptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"coupon_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"customer_user_id" uuid NOT NULL,
	"discount_paise" integer NOT NULL,
	"status" varchar(10) DEFAULT 'applied' NOT NULL,
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "coupons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"code" varchar(30) NOT NULL UNIQUE,
	"name" varchar(120) NOT NULL,
	"description" text,
	"discount_type" varchar(10) NOT NULL,
	"percent_bp" integer,
	"amount_paise" integer,
	"max_discount_paise" integer,
	"min_fare_paise" integer DEFAULT 0 NOT NULL,
	"service_type_ids" jsonb DEFAULT '[]' NOT NULL,
	"vehicle_category_ids" jsonb DEFAULT '[]' NOT NULL,
	"city_ids" jsonb DEFAULT '[]' NOT NULL,
	"routes" jsonb DEFAULT '[]' NOT NULL,
	"customer_eligibility" varchar(10) DEFAULT 'all' NOT NULL,
	"usage_limit" integer,
	"per_customer_limit" integer DEFAULT 1,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"stackable" boolean DEFAULT false NOT NULL,
	"visible" boolean DEFAULT false NOT NULL,
	"status" varchar(10) DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupons_value_check" CHECK (("discount_type" = 'percent' and "percent_bp" between 1 and 10000) or ("discount_type" = 'fixed' and "amount_paise" > 0))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "coupon_redemptions_coupon_booking_key" ON "coupon_redemptions" ("coupon_id","booking_id");--> statement-breakpoint
CREATE INDEX "coupon_redemptions_customer_idx" ON "coupon_redemptions" ("customer_user_id","coupon_id");--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_coupon_id_coupons_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id");--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_booking_id_bookings_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_customer_user_id_users_id_fkey" FOREIGN KEY ("customer_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;