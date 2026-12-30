# GoCabxi Backend

Minimal NestJS (TypeScript) starter for GoCabxi.

- API base path: `/api/v1`
- Health check: `GET /api/v1/health` (process is up)
- Readiness check: `GET /api/v1/health/ready` (PostgreSQL and Redis reachable, otherwise 503)
- Swagger docs: `/api/docs`
- Database: PostgreSQL with Drizzle ORM (`@nestjs/drizzle`); cache/queues: Redis (`ioredis`)

## Install

```bash
npm install
cp .env.example .env
```

## Run in development

```bash
npm run start:dev
```

The app listens on `PORT` from `.env` (default `3000`).

## Database and Redis

Connection settings come from environment variables (see `.env.example`):
`DATABASE_URL` or `PGHOST`/`PGPORT`/`PGDATABASE`/`PGUSER`/`PGPASSWORD` (the names Cloudways creates) plus optional `DB_SSL`, and
`REDIS_HOST`/`REDIS_PORT`/`REDIS_USERNAME`/`REDIS_PASSWORD`/`REDIS_PREFIX`.

Tables are defined in `src/database/schema.ts`. After changing them:

```bash
npm run db:generate -- --name=<what_changed>   # writes SQL to ./drizzle (read it, commit it)
npm run db:migrate                             # applies pending migrations manually
npm run db:studio                              # optional: browse the database
```

On startup the app applies pending migrations and seeds reference data, then
starts serving. If that fails it exits rather than run on an out-of-date schema.
Set `DB_MIGRATE_ON_START=false` to skip this, for example when no local database
is running.

### Roles and permissions

| Table | Contents | Source of truth |
|---|---|---|
| `roles` | 10 system roles from the SRS (vendors can later add custom roles) | `src/roles/system-roles.ts` |
| `permissions` | `<module>.<action>` keys, e.g. `bookings.view` | `src/permissions/permission-catalog.ts` |
| `role_permissions` | which role has which permission | defaults in `src/permissions/default-role-permissions.ts` |

Seeding rules:
- `super_admin` is given every permission on each start.
- A new permission is granted to the roles whose defaults list it, once, when it is first created.
  Later edits to a role's permissions (by Super Admin) are kept across restarts.
- Adding an existing permission to a role's defaults does not grant it on existing databases;
  that needs a migration or an admin change.

### Users

| Table | Contents |
|---|---|
| `users` | one sign-in identity per person: name, mobile (E.164, unique), email (lower-case, unique), password hash (staff only, scrypt), status, soft delete |
| `user_roles` | roles held by each user; `vendor_id` ties vendor roles to one vendor. A role still held by users cannot be deleted |

**First Super Admin:** set `SUPER_ADMIN_NAME`, `SUPER_ADMIN_MOBILE` (with country code, e.g. `+919876543210`),
optional `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD` (12+ characters). On the next start, if no active
Super Admin exists, the app creates one (the log shows `Created the first Super Admin`). After that the
variables are ignored: remove `SUPER_ADMIN_PASSWORD`. Invalid values are logged as an error (the API keeps running without creating the account): fix them and redeploy.

### Audit log

`audit_logs` records privileged and financial actions: actor and their roles (or `system`), action
(`<module>.<verb>`), record, previous and new values, reason, result, IP address, user agent and time.
It is **append-only**: a database trigger rejects UPDATE, DELETE and TRUNCATE. Retention changes need a
reviewed migration.

Record entries with `AuditService.record(entry, tx)` (or `recordAudit(tx, entry)`), passing the
transaction of the change so both commit together. Fields named like passwords, tokens, OTPs or secrets
are replaced with `[redacted]`. The first Super Admin's creation is the first entry.

### Authentication (staff sign-in)

Every route needs `Authorization: Bearer <access token>` unless marked `@Public()`
(health checks, sign-in, and for now the role/permission listings).

| Endpoint | |
|---|---|
| `POST /api/v1/auth/login` | `{ identifier, password }`; identifier is an email or a mobile number with country code. Returns `accessToken` (15 min), `refreshToken` (30 days, rotates), `user` |
| `POST /api/v1/auth/refresh` | `{ refreshToken }`: a new pair. Each refresh token works once; reusing one revokes that sign-in |
| `POST /api/v1/auth/logout` | `{ refreshToken }`: signs out this device |
| `POST /api/v1/auth/logout-all` | signs out every device (needs a bearer token) |
| `GET /api/v1/auth/me` | the user, roles and permission keys |

- Users are reloaded on every request: suspending or deleting a user takes effect at once.
- Wrong password and unknown account get the same `401 Invalid credentials`.
- 5 failed attempts per account (20 per IP) in 15 minutes return `429` with `Retry-After` (counted in Redis).
- Sign-ins (both results), sign-out everywhere and refresh-token reuse are written to `audit_logs`.
- Refresh tokens are stored hashed in PostgreSQL (`refresh_tokens`, `revoked_refresh_token_families`).
- `JWT_SECRET` (32+ bytes) signs access tokens. If it is missing, the app logs an error and uses a
  temporary key, so every sign-in ends at restart.

### OTP sign-in (customers, drivers, vendor users)

| Endpoint | |
|---|---|
| `POST /api/v1/auth/otp/request` | `{ mobile }` (with country code): sends a 6-digit code by SMS |
| `POST /api/v1/auth/otp/verify` | `{ mobile, code, fullName? }`: signs in; an unknown number becomes a new customer (`isNewUser: true`) |

- Codes are hashed in Redis, valid 5 minutes, single use, discarded after 5 wrong guesses.
- 30 s between sends, at most 5 per number and 20 per IP per hour (`429` with `Retry-After`).
- Platform staff must use password sign-in: no code is sent to their numbers, with the same response.
- SMS goes through SMS Gateway Hub with the DLT template; configure `SMS_API_KEY`, `SMS_SENDER_ID`,
  `SMS_ENTITY_ID`, `SMS_OTP_TEMPLATE_ID`. Without them the request answers `503` (codes are never
  logged in production). `SMS_PROVIDER=log` prints codes to the log for local development.

### Permission checks

Every route must declare who may call it, or it answers 403 (deny by default):

| Decorator | Who may call |
|---|---|
| `@Public()` | anyone (health, sign-in) |
| `@Can.Anyone()` | any signed-in user; the service decides what they see (`/auth/me`) |
| `@RequirePermission('vendors.approve')` | users whose roles grant that permission; Super Admin always |

- No token: `401`. Signed in without the permission: `403` (the log says which check refused whom).
- `GET /api/v1/roles`, `/roles/{key}/permissions` and `/permissions` need `roles.view`.
- Permission lists are cached in Redis for 5 minutes. After changing a user's roles call
  `UserPermissionsService.invalidateUser(id)`; after changing a role's permissions, `invalidateAll()`.
- Data scope: `vendorScope(user)` returns `'all'` for platform staff, otherwise the vendor ids the
  user's vendor roles are tied to. Vendor queries must filter by it (SRS BR-004).

### Master data

| Table | Contents |
|---|---|
| `service_types` | seeded: `one_way`, `round_trip`, `airport`, `local_rental` (name, description, minimum lead time, active, order). Edit only |
| `vehicle_categories` | Sedan, SUV, … (examples, seats, luggage, AC, fuel types, image URL, active, order). Names unique, any case |
| `cities` + `city_service_types` | name, state, country, coordinates, active; which service types each city offers |

Public (active entries only, for the booking form): `GET /api/v1/service-types`, `/vehicle-categories`,
`/cities?serviceType=airport`.

Admin (`/api/v1/admin/...`): list and view need `master_data.view` (Admin, Operations, Support, Finance);
`POST` needs `master_data.create` and `PATCH` (including `isActive`) needs `master_data.edit` (Admin).
Every change is audited with the previous and new values. Fares are not stored here: they belong to
the pricing rules.

### Pricing

`pricing_rules` (SRS §11): one row per service type × vehicle category, optionally for a pickup city or a
fixed route (pickup city → drop city).

**Money:** the API takes and returns **rupees** (`"baseFare": 1300`, `"perKmRate": 12.5`, at most 2
decimals) and stores integer paise, so calculations are exact. Fares are not rounded: ₹1,732.50 is
collected as ₹1,732.50. Formatting such as "₹1,26,500" is the frontend's job.

| Method | Fare |
|---|---|
| `per_km` | base + (billable km − included km) × per-km rate; billable km ≥ `minKmPerDay` × days |
| `fixed` | flat fare; extra km past `includedKm` when set (airport, fixed routes) |
| `package` | local rental (e.g. 8 h / 80 km) + extra km + extra hours |

Then driver allowance (included / charged per day / excluded), night charge (pickup in the night window,
IST), toll / parking / permit (included adds the estimate; excluded or at actual are reported, not
charged), minimum fare, discount, GST.

- Which rule applies: active, in effect at pickup time; route beats pickup city beats the all-cities
  default; then the latest `effectiveFrom`. Schedule a price change with a future `effectiveFrom`.
- `POST /api/v1/admin/pricing-rules/preview` returns the applicable rule and the fare breakdown.
- Admin: `GET/POST/PATCH /api/v1/admin/pricing-rules` with `pricing.view/create/edit`; every change is
  audited with previous values. Withdraw a rule with `isActive: false`.
- The calculation is a pure function (`src/pricing/fare-calculator.ts`) with unit tests.

### Platform settings

`GET /api/v1/admin/settings` (`settings.view`) and `PATCH` (`settings.configure`, Super Admin only;
audited):

| Setting | Default | Used for |
|---|---|---|
| `gstRatePercent` | 5 | GST on fares (cab services without input tax credit; confirm with your CA) |
| `nightStart`, `nightEnd` | 22:00, 06:00 (IST) | night charge window |
| `vendorResponseMinutes` | 15 | how long a vendor has to accept or reject an offer |
| `extraKmToleranceKm` | 5 | km over the billable distance not charged as extra km |
| `companyLegalName`, `companyGstin`, `companyAddress`, `companyState`, `companySac` | empty, `996412` | the invoicing company; invoices wait until name, GSTIN and state are set |

A pricing rule can override them (`gstRatePercent`, `nightStart`, `nightEnd`); `null` on a rule means
"use the platform setting".

### Quotes

`POST /api/v1/quotes` (public, 30 per IP per minute) prices a trip for every vehicle category:

```json
{
  "serviceType": "one_way",
  "pickup": { "address": "Chennai Airport", "latitude": 12.9941, "longitude": 80.1709, "cityId": "<city id>" },
  "drop":   { "address": "MG Road, Bengaluru", "latitude": 12.9757, "longitude": 77.6061 },
  "pickupAt": "2026-12-24T07:00:00+05:30",
  "passengers": 3
}
```

- Round trip: add `returnAt`; days are IST calendar days (both ends), distance is doubled.
  Local rental: `hours` instead of `drop`.
- Checks: service active; pickup city active and offering the service; pickup at least the service's
  minimum lead time ahead and at most 90 days; round trips at most 30 days.
- Options: active vehicle categories seating the passengers that have a pricing rule, cheapest first,
  each with the full fare breakdown (rupees).
- Distance is computed by the server: Google Distance Matrix when `GOOGLE_MAPS_API_KEY` is set,
  otherwise straight line × 1.3 (`distanceSource: "estimate"`). A distance sent by the app is ignored.
- Quotes are saved and hold for 15 minutes (`expiresAt`); `GET /api/v1/quotes/{id}` reads one back.
  The booking step will take a quote id and vehicle, so the fare shown is the fare charged.

### Bookings

Customer (signed in; every query is limited to their own bookings):

| Endpoint | |
|---|---|
| `POST /api/v1/bookings` | `{ quoteId, vehicleCategoryId, passengerName?, passengerMobile?, passengerEmail?, specialNotes? }`. Optional `Idempotency-Key` header: a retry with the same key returns the same booking (200) |
| `GET /api/v1/bookings?filter=upcoming\|completed\|cancelled` | own bookings |
| `GET /api/v1/bookings/{reference}` | one of their bookings (someone else's is 404) |
| `POST /api/v1/bookings/{reference}/cancel` | `{ reason? }`, before the trip starts |

- Reference like `GCX-7KQ4M2` (no 0/O/1/I), immutable.
- The fare is copied from the quote option (`fareSnapshot`, paise) and never recalculated, even if
  prices change later. The quote must not have expired; a quote is booked at most once (409).
- Passenger defaults to the signed-in user's name and mobile.
- Status starts at `pending_payment` and moves only along the SRS lifecycle (`src/bookings/booking-status.ts`):
  `pending_payment → payment_confirmed → confirmed → vendor_offered → vendor_accepted →
  driver_assigned → driver_reached → trip_started → trip_completed → invoice_generated → settled`,
  plus `cancelled` before the trip starts and the recovery paths back to `confirmed` / `vendor_accepted`.
- Every change is recorded in `booking_status_history` (who, when, reason).

Staff: `GET /api/v1/admin/bookings?reference=&mobile=&status=&from=&to=` and
`GET /api/v1/admin/bookings/{reference}` (with history) need `bookings.view`;
`POST /api/v1/admin/bookings/{reference}/status` `{ status, reason? }` needs `bookings.edit`, requires a
reason to cancel or move back, and is audited.

### Payments (Razorpay)

1. `POST /api/v1/bookings/{reference}/payments` (the booking's customer): creates a Razorpay order for
   the booking's locked fare, or reuses the open one, and returns the Checkout options
   (`keyId`, `orderId`, `amountPaise`, `prefill`, …).
2. The app opens Razorpay Checkout with them.
3. `POST /api/v1/payments/verify` with Checkout's `razorpayOrderId`, `razorpayPaymentId`,
   `razorpaySignature`: the signature is checked with the key secret; then the payment is `paid` and
   the booking moves `pending_payment → payment_confirmed → confirmed` (system).
4. `POST /api/v1/payments/razorpay/webhook` (Razorpay → server): checked with `X-Razorpay-Signature`
   over the raw body; each `X-Razorpay-Event-Id` is processed once. Handles `payment.captured`,
   `order.paid` (confirm) and `payment.failed`. Confirms bookings even if the app never calls verify.

- A webhook amount different from the order is not trusted (audit `payments.amount_mismatch`).
- A payment for a booking already cancelled or paid is recorded, flagged (audit
  `payments.refund_needed`) and refunded in full automatically.
- `GET /api/v1/bookings/{reference}/payments` (customer) and `GET /api/v1/admin/payments`
  (`payments.view`: Finance, Admin) list payments.
- Settings: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`. Without the keys,
  starting a payment answers 503; without the webhook secret, the webhook answers 503.

### Cancellation and refunds

`cancellation_policies` (SRS §20, BR-011; Super Admin UI §15): time windows before pickup with the share of
the fare kept, plus a no-show charge. The policy **in effect when the booking is cancelled** applies; a
service type's own policy beats the all-services default. A default is seeded on a fresh database
(review it):

| Cancelled | Charge |
|---|---|
| 24 h or more before pickup | 0% |
| 2-24 h before | 25% |
| under 2 h before | 50% |
| after pickup time, or no-show | 100% |

- `GET /api/v1/cancellation-policies?serviceType=` (public) shows the policies in effect.
- Admin: `GET/POST/PATCH /api/v1/admin/cancellation-policies` (`master_data.*`); windows in hours and
  percent, optional `fixedCharge` in rupees; a 0-hour window is required. Audited.
- Customer: `GET /api/v1/bookings/{reference}/cancellation` previews paid, charge and refund;
  `POST /api/v1/bookings/{reference}/cancel` applies them. Unpaid bookings are never charged.
- Staff cancel (`POST /api/v1/admin/bookings/{reference}/status` with `status: cancelled`) takes
  `cancellationCharge`: `none` (default, full refund, e.g. no vendor), `policy` or `no_show`.

Refunds (`refunds` table) go back through Razorpay (POST /v1/payments/:id/refund), created in the
cancellation's transaction and sent after it commits. Refund ids are sent in the refund notes, so a
retry finds a refund whose answer was lost instead of refunding twice. Statuses: `pending` (sent, awaiting
Razorpay), `processed`, `failed` (kept for Finance). The `refund.processed` / `refund.failed` webhooks
update them; payments become `refunded` or `partially_refunded`. A payment that arrives after
cancellation is refunded in full automatically. Finance: `GET /api/v1/admin/refunds?status=`
(`refunds.view`) and `POST /api/v1/admin/refunds/{id}/retry` (`refunds.refund`).

### Vendors (onboarding)

`vendors` (SRS §12; Vendor UI §1-5) with service cities, service types and vehicle categories, status
history and versioned commercial terms. Status: `draft → submitted → under_review → approved → active ⇄
suspended`, `rejected` back to the vendor for resubmission, `deactivated` final. **Only `active`
vendors receive bookings**; activation needs commercial terms.

Vendor portal (any signed-in user; limited to their own vendor):

| Endpoint | |
|---|---|
| `POST /api/v1/vendor/registration` | `{ displayName, … }`: creates a draft vendor; the caller becomes its Vendor Admin (one vendor per user; not for staff) |
| `GET /api/v1/vendor/profile` | own vendor (bank account in full for the Vendor Admin) |
| `PATCH /api/v1/vendor/profile` | everything while draft/rejected; only contact details after submitting |
| `POST /api/v1/vendor/profile/submit` | needs legal name, business type, address, PAN, bank (holder, account, IFSC), ≥1 city, service and vehicle category; lists what is missing |

Admin (`/api/v1/admin/vendors`): list/search and detail with history (`vendors.view`; bank account masked
unless `settlements.view`), create for an owner's mobile who becomes Vendor Admin and signs in by OTP
(`vendors.create`), edit (`vendors.edit`), `review`/`approve`/`activate` (`vendors.approve`), `reject`
with reason (`vendors.reject`), `suspend`/`deactivate` with reason (`vendors.delete`),
`GET/PUT …/commercial-terms` (`commission` % or `fixed_payout` ₹, minimum payout; `vendors.configure`).
All changes are audited.

Not yet: vendor documents (waiting on the storage decision) and vendor staff.

### Drivers and vehicles

Each vendor manages only its own drivers and vehicles (SRS §14, §16, BR-004/005); GoCabxi verifies them.
Status: `pending → active` (approved) or `rejected`; `active ⇄ suspended`; `deactivated` final. Only
**active** drivers and vehicles with unexpired documents are `assignable` (BR-002, BR-003, BR-016).

- Driver: profile, government ID (masked unless Vendor Admin or `drivers.approve`), licence number
  (unique), class (LMV, LMV-TR, TRANS, …) and expiry. Adding a driver creates a sign-in account on their
  mobile with the `driver` role (OTP); `GET /api/v1/driver/profile` is the driver app's view. A mobile
  that is already a driver elsewhere, or a staff account, is refused.
- Vehicle: registration (normalised, e.g. `TN01AB1234`, unique), make, model, category (one of the
  vendor's), fuel, seats, insurance / permit / fitness / PUC expiries, `inMaintenance`.
- Changing identity details (licence, ID, registration, category…) sends an approved record back to
  `pending`; renewing expiry dates does not. Approval is refused while a document is expired.
- Mapping: `POST /api/v1/vendor/drivers/{id}/vehicles` `{ vehicleId }` (both active, same vendor);
  `DELETE …/vehicles/{vehicleId}` ends it. Suspending or deactivating ends mappings.
- Vendor portal: `/api/v1/vendor/drivers`, `/api/v1/vendor/vehicles` (`drivers.*` / `vehicles.*`; the
  Vendor Admin has them, the Vendor Dispatcher can view).
- Admin: `/api/v1/admin/drivers`, `/api/v1/admin/vehicles` with `?status=&vendorId=&expiringWithinDays=`,
  detail with history, `approve` / `reject` / `suspend` / `reactivate` / `deactivate` (reason required to
  reject, suspend or deactivate). Audited.
- Document files are not stored yet (waiting on the storage decision); numbers and expiry dates are.

### Dispatch (vendor-led)

SRS §17: Customer → GoCabxi → eligible vendor → vendor accepts → vendor assigns its driver and vehicle.

1. When a booking becomes `confirmed` (payment received), it is offered automatically to the best
   **eligible** vendor: `active`, covering the pickup city, service and vehicle category, with at least one
   assignable vehicle of that category seating the passengers and one active driver; most assignable
   vehicles first. Offers expire after `vendorResponseMinutes` (platform setting, default 15).
2. Vendor inbox `GET /api/v1/vendor/offers`: `accept` (before the deadline), `reject` (reason; goes to
   the next vendor). The passenger's mobile is shown only after accepting.
3. `assign` `{ driverId, vehicleId }`: the vendor's own active driver and vehicle, documents valid,
   mapped to each other, of the booked category with enough seats, and not on an overlapping trip
   (trip time estimated at 40 km/h + 1 h turnaround; rentals by hours; round trips until return).
   `reassign` (reason) before the trip starts; `release` (reason) gives the booking back for re-offer.
4. A booking holds at most one open offer and one active assignment (database constraints, BKG-012).
   Rejected, expired and released bookings move to the next vendor not tried; when none is left the
   booking stays `confirmed` in the Operations queue. Expired offers are swept every minute
   (`DISPATCH_SWEEP_ENABLED=false` turns it off; rows are claimed with SKIP LOCKED).
5. Operations: `GET /api/v1/admin/dispatch/queue`, `GET /api/v1/admin/bookings/{ref}/dispatch` (offers,
   assignments, eligible vendors; `dispatch.view`); `POST …/dispatch/auto` and `…/dispatch/offer`
   `{ vendorId, reason }` (`bookings.assign`); `…/dispatch/assign` `{ driverId, vehicleId, reason }`
   direct assignment (`bookings.reassign`). The generic status endpoint no longer moves bookings into
   or out of dispatch states.
6. Customers see the assigned driver and vehicle on their booking; drivers see their trips with the
   passenger's contact at `GET /api/v1/driver/trips`. Cancelling withdraws the offer and frees the driver.

### Trips (driver app)

SRS §18: the trip is kept apart from the booking (`trips`, `trip_events`) and linked by the booking.

- Assigning a driver creates (or, on reassignment, resets) the trip with a **4-digit start code** shown
  only to the customer on their booking (`trip.startOtp`, until the trip starts).
- Driver (`/api/v1/driver/trips/{reference}/…`, only the assigned driver): `confirm` → `en-route` →
  `arrived` (booking `driver_reached`) → `start` `{ otp, odometerKm? }` (booking `trip_started`; 5 wrong
  codes return 429 and Operations must start it) → `complete` `{ odometerKm | actualKm, waitingMinutes,
  toll, parking, otherExpenses, notes }` (booking `trip_completed`; actual km from the odometer
  difference). `exception` `{ type: breakdown | delay | customer_issue | accident | other, note }` flags
  the trip for Operations. Steps accept optional `latitude` / `longitude`; every step is an event.
- Driver availability follows: `on_trip` on start, `available` on completion.
- Operations: `GET /api/v1/admin/trips?status=&openException=true`, `GET /api/v1/admin/bookings/{ref}/trip`
  (`dispatch.view`); `…/trip/resolve-exception`, `…/trip/start` and `…/trip/complete` with a reason
  (`bookings.edit`, audited).
- Releasing, reassigning or cancelling before the start cancels the trip.
- Not yet: live location tracking.

### Final fare and invoices

When a trip completes, the **final fare** is the booked fare (never recalculated) plus:

| Extra | Rule | GST |
|---|---|---|
| Extra km | actual km − billable km − `extraKmToleranceKm` (setting, default 5), at the rule's extra-km rate | yes |
| Waiting | minutes beyond the rule's free minutes, at its per-minute rate | yes |
| Toll / parking | the amounts the driver reported, only when the rule bills them `actual` | no (at cost) |

- `GET /api/v1/bookings/{ref}/final-fare` (customer) shows booked total, extras, total, paid and
  `balanceDue`. A balance is paid through the same `POST /api/v1/bookings/{ref}/payments` flow
  (order `purpose: balance`).
- The **GST tax invoice** is issued automatically once the final fare is paid in full, no refund is
  pending and the company details are set (`companyLegalName`, `companyGstin`, `companyState`,
  `companyAddress`, `companySac` default 996412 in `PATCH /api/v1/admin/settings`); the booking becomes
  `invoice_generated`. Number `GCX/2627/000001` (sequential per April-March financial year, within GST's
  16 characters). Place of supply is the pickup state: CGST + SGST if it is the company's state,
  otherwise IGST. Tolls and parking are listed as non-taxable reimbursements.
- Customer: `GET /api/v1/bookings/{ref}/invoice` and `/invoice.html` (printable; "Save as PDF").
- Staff: `GET/POST /api/v1/admin/bookings/{ref}/final-fare` (waive extras, ± adjustment before GST,
  reason required, audited; any over-payment is refunded; `bookings.edit`), `POST …/invoice` (issue now
  or say what is missing; `invoices.create`), `GET /api/v1/admin/invoices` and `/admin/invoices/{number}`
  (URL-encoded; `invoices.view`).
- Invoices are never edited; corrections after issue will be credit notes (not built yet).
- Not yet: extra hours on local rental packages, credit notes. Have your CA confirm the GST treatment
  (5% rate, SAC, tolls as pure-agent reimbursements).

### Vendor settlements

When a booking's invoice is issued, a **vendor earning** is recorded with the vendor's commercial
terms in effect at pickup:

- fare = the invoice's taxable value (GST stays with GoCabxi);
- `commission` model: payout = fare − commission %; `fixed_payout`: the fixed amount; never below
  the minimum payout;
- tolls and parking the driver paid are added back in full.

A vendor with no terms in effect gets an `on_hold` earning, worked out again at the next settlement.

Finance (`settlements.*`):

1. `POST /api/v1/admin/settlements` `{ vendorId, upTo? }` collects the vendor's pending earnings into a
   `draft` (`STL-XXXXXX`) with the vendor's bank details at that time.
2. `POST …/{ref}/approve` by **someone other than the creator** → `approved`.
3. After the bank transfer, `POST …/{ref}/paid` `{ paymentReference: UTR, paidAt? }` → `paid`; the
   earnings become `settled` and the bookings `settled`.
4. `POST …/{ref}/cancel` `{ reason }` before payment returns the earnings to pending.

Also `GET /api/v1/admin/settlements`, `/admin/settlements/{ref}`, `/admin/vendor-earnings`. Vendors see
`GET /api/v1/vendor/earnings` (with totals), `/vendor/settlements` and `/vendor/settlements/{ref}`
(account number masked). Money is moved outside the system (bank transfer); RazorpayX payouts can come
later.

### Website content (CMS)

Admin and Marketing manage it (`cms.view/create/edit/delete`) under `/api/v1/admin/cms`. The website reads
published content, with no sign-in, under `/api/v1/content` (cached 60 s).

- **Images**: `POST /admin/cms/images` (multipart `file` and `alt`; JPEG, PNG or WebP up to 5 MB). They're
  public at `/api/v1/content/images/{id}.{ext}`, cached for a year (Cloudflare keeps them at the edge).
  Content refers to images by id; responses give `{ id, url, alt }` with a path, so the website adds the API
  host. An image in use can't be deleted.
- **Pages**: the standard pages are created empty and unpublished at startup, with the sections from the UI
  document: `about-us`, `terms-and-conditions`, `refund-policy`, `privacy-policy`, `contact-us`, `careers`, `media`
  and `blog` (the listing intros). They can't be deleted. The admin fills them in:
  - `PATCH /admin/cms/pages/{slug}/sections/{key}` edits one section's `title` or `html`.
  - `PATCH /admin/cms/pages/{slug}` changes `title`, `effectiveDate`, `data` (contact numbers, address details,
    stats, CTA) or `seo`.
  - `PUT /admin/cms/pages/{slug}` replaces the whole draft, which is how to add a section or a new page.
  - Edits are drafts until `POST .../publish`; `.../unpublish` takes the page down.
  - The website reads `GET /content/pages/{slug}`.
- **Blog and media** (`{kind}` = `blog` | `media`): `/admin/cms/posts/{kind}` and
  `/admin/cms/categories/{kind}`; authors at `/admin/cms/authors`. Status goes draft → review → published (a
  future `publishAt` schedules it) → archived, via `POST .../{id}/status`. Also `.../duplicate`. Blog posts
  need an excerpt, content, featured image, category and author before publishing. The website reads
  `GET /content/posts/{kind}?category=&tag=&q=&featured=&page=&pageSize=` and `/content/posts/{kind}/{slug}`
  (with related posts), plus `/content/categories/{kind}`.
- **Banners** by placement (`home_hero`, ...) with optional start and end dates; **testimonials**; **popular
  routes and destinations** (`/admin/cms/places/{route|destination}`, read at `/content/places/{kind}[/{slug}]`).
- **SEO**: every page, post and place has `seo` (title, description, keywords, canonical URL, OG title,
  description and image, robots, schema type, sitemap switch), with defaults from its title and excerpt.
  Other paths (home, listings) go in `/admin/cms/seo` and are read with `GET /content/seo?path=/`.
  `GET /content/sitemap` lists every indexable path for sitemap.xml: `/{page}`, `/blog/{slug}`,
  `/media/{slug}`, `/routes/{slug}`, `/destinations/{slug}`.
- **Editor HTML is cleaned when saved**: formatting, links, tables, images and YouTube or Vimeo embeds stay;
  scripts, styles, event handlers and `javascript:` links are removed.

### Website forms

The website posts these without sign-in, as `multipart/form-data` (or JSON when there's no file). Each answers
`201 { reference, message }`. `GET /api/v1/forms/options` gives the dropdown choices and whether Turnstile is on.

- **Careers**: `GET /api/v1/careers/jobs` and `/careers/jobs/{slug}` list open jobs (status `open` and not past
  the deadline). `POST /api/v1/forms/careers` with `resume` (PDF, max 5 MB) and `jobSlug` (leave it out for a
  general application). Admin manages jobs at `/api/v1/admin/careers/jobs` and reviews applications at
  `/admin/careers/applications` (`careers.*`; new → reviewing → shortlisted → rejected or hired).
- **Contact Us**: `POST /api/v1/forms/contact`, with an optional `attachment`. Booking support, cancellation,
  refund and payment enquiries need `bookingReference`. Support reviews them at `/api/v1/admin/enquiries`
  (`support.view/edit`).
- **Vendor enquiry**: `POST /api/v1/forms/vendor` with the business, service and fleet details (`fleet` as a
  JSON array, as text in multipart) and optional documents (`business_registration`, `gst_certificate`, `pan`,
  `owner_id`, `other`). Reviewed at `/api/v1/admin/vendor-applications` (`vendors.view/edit`). Making the vendor
  account stays a separate step; link it with `vendorId` when marking the application converted.
- **Files** are private: staff get 5-minute links (`.../resume`, `.../attachment`, `.../documents/{index}`), and
  each opening is audited.
- **Spam protection**:
  - 5 submissions a minute per IP, and 5 a day per email for each form.
  - A hidden `faxNumber` field (the honeypot): the website hides it with CSS, and forms that fill it are
    answered normally but not stored.
  - Cloudflare Turnstile when `TURNSTILE_SECRET_KEY` is set: then each form needs `turnstileToken` from the
    widget.
  - `consent: true` is required.

### Documents and photos

Files live in one **private** Cloudflare R2 bucket (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`,
`R2_SECRET_ACCESS_KEY`, `R2_BUCKET`). Nothing is public: the API hands out signed links, 5 minutes for
documents and 1 hour for photos. Without the R2 settings, uploads answer 503 (`FILE_STORAGE_UNAVAILABLE`).
Tests always use an in-memory disk, never the bucket.

- **Uploads** are `multipart/form-data`, at most 5 MB. The type is read from the file's bytes, not its
  name: documents PDF, JPEG, PNG or WebP; photos JPEG, PNG or WebP. Files get random names.
- **Documents** (`GET /api/v1/document-types` lists the types): fields `type`, `documentNumber`,
  `issueDate`, `expiryDate` (required for licence, insurance, permit, fitness, PUC), `file` (front) and
  `back` (optional).
  - Vendor: `/api/v1/vendor/documents` (its own; Vendor Admin changes them),
    `/api/v1/vendor/drivers/{id}/documents`, `/api/v1/vendor/vehicles/{id}/documents`.
  - Each has `GET` (current; `?history=true` for all), `POST` (upload),
    `GET /{documentId}/files/{front|back}` (a signed link, audited) and `DELETE /{documentId}`
    (only before verification).
  - Staff: the same under `/api/v1/admin/{vendors|drivers|vehicles}/{id}/documents`, plus
    `POST /{documentId}/verify` (`*.approve`) and `/reject` with a reason (`*.reject`). The review queue
    is `GET /api/v1/admin/documents?status=pending`. A newly verified document replaces the earlier
    verified one of its type (`replaced`, kept in history).
- **Photos**: `PUT`/`GET`/`DELETE /api/v1/me/photo` for anyone signed in;
  `PUT /api/v1/vendor/drivers/{id}/photo` and `/api/v1/vendor/vehicles/{id}/photo` for vendors. Driver and
  vehicle views include `photoUrl`. A new photo deletes the old file.

### Credit notes

GST: an invoice cannot be changed once issued; a credit note lowers it.

- **Finance** (`invoices.create`): `POST /api/v1/admin/invoices/{number}/credit-notes` (number URL-encoded,
  e.g. `GCX%2F2627%2F000001`) with `fareAmount` (before GST) and/or `tollsAmount` and a `reason`. GST is
  reversed at the invoice's rate and split as on the invoice (CGST + SGST, or IGST); the last credit
  takes exactly the GST left, so credits never add up to more than the invoice. Its own series,
  `GCN/2627/000001`. Audited.
- **The money:** refunded to the customer's payments at once (`refund: false` when paid back another
  way). For a postpaid company it comes off the next statement instead (and off what they owe).
- **The vendor:** GoCabxi bears the credit unless `recoverFromVendor: true`, which works the vendor's
  payout out again on the lower fare, only while that trip is not yet settled.
- **Where it shows:** on the invoice (`creditNotes`, `netTotal`) and the printable invoice; printable
  credit notes at `GET /api/v1/admin/credit-notes/{number}/html` and, for the customer,
  `GET /api/v1/bookings/{ref}/credit-notes/{number}/html`. The register for GST returns:
  `GET /api/v1/admin/credit-notes?from=&to=` and `/api/v1/admin/credit-notes.csv`.

### Corporate bookings

SRS §26 (CORP-001 to CORP-006). Phase 1: Operations set companies up and can book for them; employees
book on the company account in the customer app. A company self-service portal is Phase 2.

- **Accounts** (`corporate.*`, under `/api/v1/admin/corporate/accounts`): company profile with legal name,
  GSTIN, billing address, state and email, contact, and optional cost centers (a fixed list, and whether
  every booking must name one). `suspend` / `activate` (no new bookings while suspended).
- **Terms** (`PUT …/{id}/terms`, `corporate.configure`, with a reason, audited): `prepaid` (each booking
  is paid as usual) or `postpaid` with a `creditLimit` and `creditDays`; a contract `discountPercent` off
  the fare before GST; and `approvalRequired`. A pricing rule with `corporateAccountId` is the company's
  own rate card (CORP-002), used instead of the public rate.
- **Authorised users** (`…/{id}/members`): added by mobile, with a role (`employee` books; `approver`
  also approves; `admin` also sees all the company's bookings and statements), employee code and default
  cost center. A new number gets a customer account, so they sign in with an OTP.
- **Employees** (customer app): `GET /api/v1/corporate/accounts`, then for a quote
  `GET …/accounts/{id}/quotes/{quoteId}` (the contract fares) and `POST …/accounts/{id}/bookings` with
  `costCenter`. Postpaid bookings take no payment. With approval on, an employee's booking waits as
  `pending_approval`; approvers use `GET /api/v1/corporate/approvals` and `…/{ref}/approve` or `reject`
  (not their own). Operations can do the same under `/api/v1/admin/corporate`, and book for an employee
  with `POST …/accounts/{id}/bookings` `{ memberId, … }` (no approval needed).
- **Credit** (CORP-003): a postpaid booking is refused when it is more than the available credit (limit
  less unpaid statements and bookings not billed yet, at their fare).
- **Invoices and statements** (CORP-005): a company booking's invoice is made out to the company with its
  GSTIN, employee and cost center; postpaid invoices are issued without waiting for payment. Finance bills
  a past period with `POST …/accounts/{id}/statements` `{ from, to }`: every postpaid trip invoice and
  cancellation charge not billed before, with a summary by cost center and a CSV. `POST
  /api/v1/admin/corporate/statements/{id}/payments` records money received (NEFT, cheque…); a statement
  past its due date with a balance shows as overdue. Company admins see their statements in the app.
- Company discounts are GoCabxi's, like coupons: the vendor is paid on the fare before the discount. A
  postpaid cancellation charge goes on the next statement.

### Live tracking

SRS OBJ-006, CUS-APP-005, VEN-009.

- **Driver app:** `POST /api/v1/driver/trips/{ref}/location` `{ points: [{ latitude, longitude, accuracy?,
  speed?, heading?, recordedAt? }] }` every 10–30 seconds, from *en route* until the trip is completed.
  Up to 100 points per call, so the app can send what it kept while offline. Points older than a day
  are skipped; before setting off or after the trip the call is refused.
- **Customers:** `GET /api/v1/bookings/{ref}/tracking` shows the driver and car once assigned (nothing
  before), and while the car is coming or on the trip its position, an ETA to the pickup or the drop
  (straight line × 1.3 at 30 km/h; the apps can use Google Maps for a road ETA) and `stale` when there
  has been no signal for 5 minutes. The position is never shown after the trip.
- **Operations:** `GET /api/v1/admin/tracking/live` lists every trip under way with its last position;
  `noSignal` counts the cars with no recent fix. `GET /api/v1/admin/bookings/{ref}/tracking` gives a
  trip's full path, also after it ends, with the GPS distance next to what the driver reported, for
  fare disputes.
- **Vendors:** the same for their own trips under `/api/v1/vendor/tracking/live` and
  `/api/v1/vendor/bookings/{ref}/tracking`.
- **Privacy:** GPS points are deleted after 90 days (an hourly clean-up; `TRACKING_SWEEP_ENABLED=false`
  turns it off).

### Coupons and promotions

SRS §25 (MKT-001 to MKT-007).

- **Marketing** (`coupons.*`): `POST /api/v1/admin/coupons` with a code (or one is generated), name,
  `discountType` `percent` (with `percent` and an optional `maxDiscount` cap) or `fixed` (`amount`), and
  optional rules: `minFare` (before discount and GST), `serviceTypeIds`, `vehicleCategoryIds`, `cityIds`
  (pickup), `routes` (pickup → drop city pairs), `customerEligibility` (`all`, `new` = first booking,
  `existing` = has travelled), `usageLimit` (total), `perCustomerLimit` (default 1), `startsAt`/`endsAt`,
  `stackable` (may be combined with other stackable coupons) and `visible` (listed under Offers). Empty
  lists mean "any". `PATCH` changes it for new bookings (the code is fixed once used); `pause`,
  `activate`; `DELETE` archives it. `GET …/{id}` shows uses, customers and discount given;
  `…/redemptions` lists each use. Every change is audited.
- **Customers:** `GET /api/v1/coupons/offers` (public) lists current offers.
  `POST /api/v1/coupons/check` `{ quoteId, vehicleCategoryId, codes }` shows the discount and new fare;
  `POST /bookings` with `couponCodes` applies them. Each coupon is checked for dates, status, the trip,
  the minimum fare, the customer and its usage limits, with clear messages (e.g. *GO100 has expired*).
  Stacked coupons apply one after another on what is left.
- **The fare:** the discount comes off before GST and shows as a Discount line on the fare and invoice.
  GoCabxi funds it: the vendor is paid on the fare before the discount. Revenue reports show gross fare,
  discounts and taxable value.
- **Afterwards:** a cancelled booking gives its coupon use back. A rescheduled booking keeps its coupons,
  worked out again on the new fare.

### Rescheduling and booking changes

SRS CAN-005, CAN-006 and ADM-004. The pickup time can move until the driver sets off. Route, vehicle and
service type stay the same (for those, cancel and book again).

- **Customers:** `GET /api/v1/bookings/{reference}/reschedule?pickupAt=…` shows the new fare, the
  difference, any refund and the amount due, without changing anything. `POST …/reschedule`
  `{ pickupAt, returnAt?, reason? }` applies it. This works until `rescheduleCutoffHours` before the
  booked pickup (default 4), the new pickup must be at least that far ahead too, and a booking can be
  rescheduled at most `maxReschedules` times (default 2). Super Admin changes both in
  `PATCH /api/v1/admin/settings`. A round trip's return moves by as much as the pickup unless
  `returnAt` is given.
- **Fare:** priced again for the new time with the same vehicle and distance (night charge, the rule
  in force then, trip days). Paid more than the new fare: the difference is refunded at once. Paid less:
  the difference can be paid now (`POST /bookings/{reference}/payments` takes the amount due), or it is
  collected with the final fare after the trip. An unpaid booking is charged the new fare.
- **Vendor and driver:** an open offer stays with the vendor and shows the new time. An assigned driver
  keeps the trip if they and the vehicle are free at the new time, and must confirm it again; if not, the
  assignment ends and the booking goes back to the vendor (`vendor_accepted`) to assign someone else.
- **Operations** (`bookings.edit`): `POST /api/v1/admin/bookings/{reference}/reschedule`
  `{ pickupAt, returnAt?, reason, keepFare? }` with no cut-off or limit; `keepFare: true` keeps the
  booked fare (e.g. goodwill).
- **Details:** `PATCH /api/v1/bookings/{reference}` changes the passenger name, mobile, email and notes
  until the trip starts; `PATCH /api/v1/admin/bookings/{reference}` (with a reason) also changes the
  passenger count, up to the vehicle's seats.
- **History:** every change is kept with the fare before and after, any refund, who made it and why,
  at `GET /bookings/{reference}/changes` (customers) and `GET /admin/bookings/{reference}/changes`
  (staff), and in the audit log.

### Trip ratings

SRS CUS-APP-009 and DRV-MGT-009.

- **Customers:** `GET /api/v1/ratings/options` lists the aspects and tags.
  `PUT /api/v1/bookings/{reference}/rating` `{ stars, aspects?, tags?, comment? }` rates a completed trip,
  or changes the rating, within 14 days of the trip ending; `GET …/rating` shows it and whether it can still
  be rated. Stars are 1–5; aspects (driver behaviour, punctuality, safe driving, cleanliness, value for money)
  are optional 1–5 scores; tags are quick chips such as *On time* or *Late pickup*.
- **Low ratings:** 2 stars or fewer opens a high-priority support ticket (category Driver) for the customer,
  with the tags and comment, once per trip. The customer follows it under Support.
- **Drivers:** `GET /api/v1/driver/performance`: trips assigned, completed and cancelled, completion rate,
  on-time arrival rate (within 10 minutes of pickup), km, incidents, average rating with its 1–5
  distribution, and recent comments without the customer's name.
- **Vendors:** `GET /api/v1/vendor/ratings` (`drivers.view`): average, distribution, per-driver averages
  and low ratings, and recent comments. Ratings also show in the vendor dashboard and the drivers and vendors
  reports.
- **Support** (GoCabxi staff): `GET /api/v1/admin/ratings` (`support.view`; `maxStars`, `driverId`,
  `vendorId`, `hidden`, `from`, `to`) and `POST /api/v1/admin/ratings/{id}/hide` `{ reason }` or
  `…/restore` (`support.edit`, audited). A hidden rating is left out of every average and can't be edited.

### Customer support

Tickets (SRS §22) are raised by customers, drivers and vendor users from their apps, or by staff for a
customer (by booking or mobile, e.g. after a phone call). Number `TKT-XXXXXX`.

- **Raise and follow** (any signed-in user): `GET /api/v1/support/categories`, `POST /api/v1/support/tickets`
  `{ category, subject, description, bookingReference? }` (the booking must be theirs: the customer's,
  offered to the vendor, or assigned to the driver), `GET /support/tickets`, `GET /support/tickets/{number}`,
  `POST …/messages`, `POST …/close` (confirms a resolved ticket). A vendor's users all see their vendor's
  tickets. Internal notes and assignment details are never shown here.
- **Status:** `open` → `in_progress` (first staff reply) ↔ `waiting_on_customer` → `resolved` → `closed`.
  A customer reply moves a waiting or resolved ticket back to `in_progress`.
- **Support desk** (`support.*`): list with filters (`status`, `priority`, `category`, `team`,
  `assignee=me|unassigned|id`, `breached`, `escalated`, `bookingReference`, `mobile`, `q`), `summary` counts
  for the dashboard, replies and internal notes (`internal: true`), assign to a person and/or team
  (support, operations, finance; `support.assign`), change priority, category or status, resolve (resolution
  shown to the customer), close with a reason (`resolved`, `duplicate`, `no_response`, `invalid`, `other`),
  reopen, escalate. All staff changes are audited.
- **SLA** per priority (defaults: critical 30 min / 4 h, high 2 h / 24 h, medium 8 h / 48 h, low 24 h / 72 h),
  editable at `PUT /api/v1/admin/support/sla/{priority}`. Deadlines are counted from when the ticket was
  raised, and recalculated when the priority changes. Every 5 minutes, tickets past their response
  deadline are escalated to level 1 and those past their resolution deadline to level 2, each raising the
  priority one step (`SUPPORT_SWEEP_ENABLED=false` turns this off).
- **Categories** (payment, driver, vendor, cancellation, route, lost item, complaint, other) can be added,
  renamed or switched off at `/api/v1/admin/support/categories`.
- Not yet: attachments (waiting on the storage decision) and notifications (waiting on the DLT templates).

### Dashboard and reports

All money is in rupees. Periods are Indian dates with both ends included (`?from=2026-12-01&to=2026-12-31`;
default: the last 30 days, at most 366). Rates are percentages with one decimal, or `null` when there is
nothing to divide by.

- **Super Admin dashboard** `GET /api/v1/admin/dashboard` (`dashboard.view`, GoCabxi staff only). For the period:
  bookings made, confirmed (paid) and cancelled; trips completed; money collected, refunded, invoiced,
  GST, discounts, commission and vendor payout (by invoice date). Right now: bookings awaiting payment,
  active and upcoming trips, open trip exceptions, active vendors and pending approvals, active/available/on-trip
  drivers, vehicles, documents expired or expiring within 30 days, open and SLA-breached support tickets,
  failed payments and refunds still to process. Low-wallet drivers and ratings are `null` until wallets
  and ratings exist.
- **Reports** `GET /api/v1/admin/reports/{report}` (`reports.view`, GoCabxi staff only):
  `bookings` (`groupBy=day|status|service|vehicle|route|city`), `revenue` (`groupBy=day|service|route|vehicle`;
  gross fare, discounts, taxable value, GST, reimbursements, invoiced, commission, vendor payout),
  `vendors` (offers, acceptance, rejection, response time, completion, cancellations, payout), `drivers`,
  `customers` (total, new, repeat, bookings per customer), `routes` (volume, revenue, average fare, demand),
  `payments` (paid, failed, pending, refunded, partially refunded), `settlements` (payable, on hold, settled,
  commission) and `operations` (time to first offer and to a driver, reassignment, vendor SLA, rejection
  and expiry rates). Offers withdrawn because the booking was cancelled don't count in vendor rates.
- **CSV export:** add `format=csv` to any report. Needs `reports.export` (Finance and Super Admin by
  default) and is recorded in the audit log. The file opens in Excel with Tamil names intact, and cells
  starting with `=`, `+`, `-` or `@` are written as text.
- **Vendor portal:** `GET /api/v1/vendor/dashboard` (offers, trips, fleet, documents, earnings, performance),
  `GET /api/v1/vendor/reports/drivers` and `GET /api/v1/vendor/reports/performance`, for the vendor's own data only.

### Errors, limits and checks

**Error codes.** Every error response has a stable `code` next to the message:

```json
{ "statusCode": 409, "message": "This booking is not awaiting payment", "code": "BOOKING_NOT_AWAITING_PAYMENT" }
```

Apps should react to `code`, not to the wording. Validation errors have `code: VALIDATION_FAILED` and a
list in `message`; otherwise the code falls back to the status (`UNAUTHORIZED`, `FORBIDDEN`,
`NOT_FOUND`, `CONFLICT`, `TOO_MANY_REQUESTS`, `INTERNAL_ERROR`…). The full list is in
`src/common/error-codes.ts`; a unit test fails if a new error message has no code.

**Rate limits** per client IP (from `CF-Connecting-IP`), counted in Redis:

| Endpoint | Per minute |
|---|---|
| Any endpoint | 300 |
| `POST /auth/login`, `POST /auth/otp/verify` | 10 |
| `POST /auth/refresh` | 30 |
| `POST /bookings`, `POST /bookings/{ref}/cancel` | 10 |
| `POST /bookings/{ref}/payments`, `POST /payments/verify` | 20 |
| Razorpay webhook, health checks | not limited |

Over the limit: `429` with `code: RATE_LIMITED` and `Retry-After` (seconds). These come on top of the
existing OTP, failed sign-in and quote limits.

**Startup check.** The app refuses to start, listing what to fix (never the values), if a setting is
malformed (port, true/false, `DB_POOL_MAX`), half-set (Razorpay key without secret, SMS key without
sender/entity/template), or `JWT_SECRET` is under 32 bytes. With `APP_ENV=production` (set at go-live; not `NODE_ENV`, which would break the Cloudways build) it also requires
`JWT_SECRET`, the database, `REDIS_HOST` and the SMS settings, and refuses `SMS_PROVIDER=log`,
`RATE_LIMIT_ENABLED=false` and the test checkout with live Razorpay keys.

**Security headers** (helmet): HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options`, referrer
policy; no `X-Powered-By`. The invoice page has its own strict Content-Security-Policy.

**CI.** `.github/workflows/ci.yml` runs type check, lint, unit and e2e tests and the build on every push
to `main` and on pull requests (no secrets needed). Results are in the repository's **Actions** tab.

### Test checkout page

With `TEST_CHECKOUT_ENABLED=true`, `GET /test-checkout` serves `tools/test-checkout.html`: OTP sign-in →
quote → book → Razorpay Checkout (test mode) → verify → booking status. It calls the API on the same
origin and holds no secrets (the access token stays in the browser tab's session storage). It is off
by default and logs a warning while on; turn it off after testing.

## Tests

```bash
npm run test       # unit tests (*.pg.spec.ts run the real migrations on in-process PostgreSQL via PGlite)
npm run test:e2e   # end-to-end tests
```

## Build

```bash
npm run build
npm run start:prod   # runs node dist/main
```

## Docker

```bash
docker build -t gocabxi-backend .
docker run -p 3000:3000 --env-file .env gocabxi-backend
```
