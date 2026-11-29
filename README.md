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

Temporary public endpoints (until authentication is added):
`GET /api/v1/roles`, `GET /api/v1/roles/{key}/permissions`, `GET /api/v1/permissions`.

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
