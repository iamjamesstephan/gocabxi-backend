CREATE TABLE "quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"service_type_id" uuid NOT NULL,
	"pickup_city_id" uuid NOT NULL,
	"drop_city_id" uuid,
	"pickup" jsonb NOT NULL,
	"drop" jsonb,
	"pickup_at" timestamp with time zone NOT NULL,
	"return_at" timestamp with time zone,
	"hours" integer,
	"passengers" integer DEFAULT 1 NOT NULL,
	"distance_km" double precision NOT NULL,
	"distance_source" varchar(20) NOT NULL,
	"options" jsonb NOT NULL,
	"customer_user_id" uuid,
	"ip_address" varchar(45),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "quotes_created_at_idx" ON "quotes" ("created_at");--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_service_type_id_service_types_id_fkey" FOREIGN KEY ("service_type_id") REFERENCES "service_types"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_pickup_city_id_cities_id_fkey" FOREIGN KEY ("pickup_city_id") REFERENCES "cities"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_drop_city_id_cities_id_fkey" FOREIGN KEY ("drop_city_id") REFERENCES "cities"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_customer_user_id_users_id_fkey" FOREIGN KEY ("customer_user_id") REFERENCES "users"("id") ON DELETE SET NULL;