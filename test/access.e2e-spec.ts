import type { INestApplication } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { UserPermissionsService } from '../src/access/user-permissions.service.js';
import {
  permissions,
  rolePermissions,
  roles,
  userRoles,
  users,
} from '../src/database/schema.js';
import { PERMISSIONS } from '../src/permissions/permission-catalog.js';
import { createTestApp, fastHasher } from './test-app.js';

const PASSWORD = 'correct-horse-battery';

describe('Permission checks (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  const http = () => request(app.getHttpServer());

  const roleId = async (key: string) =>
    (
      await db
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.key, key), isNull(roles.vendorId)))
    )[0].id;

  /** Creates a staff user holding `roleKeys` and returns its id and an access token. */
  const staff = async (mobile: string, roleKeys: string[]) => {
    const [user] = await db
      .insert(users)
      .values({
        fullName: `User ${mobile}`,
        mobile,
        passwordHash: await fastHasher.hash(PASSWORD),
      })
      .returning({ id: users.id });
    for (const key of roleKeys) {
      await db
        .insert(userRoles)
        .values({ userId: user.id, roleId: await roleId(key) });
    }
    const res = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: mobile, password: PASSWORD })
      .expect(200);
    return { id: user.id, token: res.body.accessToken as string };
  };

  const getRoles = (token?: string) => {
    const req = http().get('/api/v1/roles');
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  };

  beforeAll(async () => {
    ({ app, db, close } = await createTestApp());
  });

  afterAll(async () => {
    await close();
  });

  it('needs a token for the role and permission listings', async () => {
    await getRoles().expect(401);
    await http().get('/api/v1/permissions').expect(401);
    await http().get('/api/v1/roles/admin/permissions').expect(401);
  });

  it('lets Super Admin through every check', async () => {
    const { token } = await staff('+919000000101', ['super_admin']);
    await getRoles(token).expect(200);
    const perms = await http()
      .get('/api/v1/permissions')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(perms.body).toHaveLength(PERMISSIONS.length);
  });

  it('allows a role with roles.view (Admin)', async () => {
    const { token } = await staff('+919000000102', ['admin']);
    const res = await getRoles(token).expect(200);
    expect(res.body[0].key).toBe('super_admin');
  });

  it('answers 403 to a signed-in user without the permission (Finance)', async () => {
    const { token } = await staff('+919000000103', ['finance']);
    await getRoles(token).expect(403);
    // Routes for any signed-in user still work.
    await http()
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
  });

  it('applies a role change after the cache is invalidated', async () => {
    const { id, token } = await staff('+919000000104', ['marketing']);
    await getRoles(token).expect(403); // caches marketing's permissions

    await db
      .insert(userRoles)
      .values({ userId: id, roleId: await roleId('admin') });
    // The user's roles are reloaded per request; `before()` doesn't apply to admin,
    // so the cached permission list still decides until it is invalidated.
    await getRoles(token).expect(403);

    await app.get(UserPermissionsService).invalidateUser(id);
    await getRoles(token).expect(200);
  });

  it('applies a role-permission change after invalidateAll()', async () => {
    const { token } = await staff('+919000000105', ['admin']);
    await getRoles(token).expect(200);

    const [rolesView] = await db
      .select({ id: permissions.id })
      .from(permissions)
      .where(eq(permissions.key, 'roles.view'));
    await db
      .delete(rolePermissions)
      .where(
        and(
          eq(rolePermissions.roleId, await roleId('admin')),
          eq(rolePermissions.permissionId, rolesView.id),
        ),
      );
    await app.get(UserPermissionsService).invalidateAll();

    await getRoles(token).expect(403);
  });
});
