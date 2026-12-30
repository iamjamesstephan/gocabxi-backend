import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AccessModule } from './access/access.module.js';
import { validateEnv } from './config/env.validation.js';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { BookingsModule } from './bookings/bookings.module.js';
import { CancellationModule } from './cancellation/cancellation.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthController } from './health/health.controller.js';
import { MasterDataModule } from './master-data/master-data.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { PermissionsModule } from './permissions/permissions.module.js';
import { PricingModule } from './pricing/pricing.module.js';
import { QuotesModule } from './quotes/quotes.module.js';
import { RedisModule } from './redis/redis.module.js';
import { RolesModule } from './roles/roles.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { SmsModule } from './sms/sms.module.js';
import { VendorsModule } from './vendors/vendors.module.js';
import { FleetModule } from './fleet/fleet.module.js';
import { DispatchModule } from './dispatch/dispatch.module.js';
import { TripsModule } from './trips/trips.module.js';
import { BillingModule } from './billing/billing.module.js';
import { RateLimitModule } from './security/rate-limit.module.js';
import { DocumentsModule } from './documents/documents.module.js';
import { FilesModule } from './files/files.module.js';
import { CmsModule } from './cms/cms.module.js';
import { FormsModule } from './forms/forms.module.js';
import { CreditNotesModule } from './credit-notes/credit-notes.module.js';
import { CorporateModule } from './corporate/corporate.module.js';
import { TrackingModule } from './tracking/tracking.module.js';
import { CouponsModule } from './coupons/coupons.module.js';
import { RatingsModule } from './ratings/ratings.module.js';
import { ReschedulingModule } from './rescheduling/rescheduling.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { SupportModule } from './support/support.module.js';
import { SettlementsModule } from './settlements/settlements.module.js';

@Module({
  imports: [
    // Stops startup with a clear message if a setting is missing or malformed.
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    DatabaseModule,
    RedisModule,
    RateLimitModule,
    AuditModule,
    SmsModule,
    FilesModule,
    SettingsModule,
    AuthModule, // before AccessModule: authentication sets the user first
    AccessModule,
    RolesModule,
    PermissionsModule,
    MasterDataModule,
    PricingModule,
    QuotesModule,
    BookingsModule,
    CancellationModule,
    VendorsModule,
    FleetModule,
    DocumentsModule,
    DispatchModule,
    TripsModule,
    BillingModule,
    SettlementsModule,
    SupportModule,
    ReportsModule,
    ReschedulingModule,
    RatingsModule,
    CouponsModule,
    TrackingModule,
    CorporateModule,
    CreditNotesModule,
    CmsModule,
    FormsModule,
    PaymentsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
