import type { AuthUser } from '../auth/auth-user.js';
import { vendorScope } from './data-scope.js';
import { PermissionPolicy } from './permission.policy.js';
import type { UserPermissionsService } from './user-permissions.service.js';

const user = (roles: AuthUser['roles']): AuthUser => ({
  id: '018f0000-0000-7000-8000-000000000001',
  fullName: 'Test',
  mobile: '+919000000001',
  email: null,
  roles,
});

describe('vendorScope', () => {
  it('gives platform staff every vendor', () => {
    expect(
      vendorScope(
        user([{ key: 'finance', scope: 'platform', vendorId: null }]),
      ),
    ).toBe('all');
  });

  it('limits vendor users to their own vendors', () => {
    expect(
      vendorScope(
        user([
          { key: 'vendor_admin', scope: 'vendor', vendorId: 'v1' },
          { key: 'vendor_dispatcher', scope: 'vendor', vendorId: 'v1' },
          { key: 'vendor_dispatcher', scope: 'vendor', vendorId: 'v2' },
        ]),
      ),
    ).toEqual(['v1', 'v2']);
  });

  it('gives drivers and customers no vendor data', () => {
    expect(
      vendorScope(user([{ key: 'driver', scope: 'driver', vendorId: null }])),
    ).toEqual([]);
  });
});

describe('PermissionPolicy', () => {
  const has = vi.fn();
  const policy = new PermissionPolicy({
    has,
  } as unknown as UserPermissionsService);

  beforeEach(() => has.mockReset());

  it('lets Super Admin through before any lookup', () => {
    expect(
      policy.before(
        user([{ key: 'super_admin', scope: 'platform', vendorId: null }]),
      ),
    ).toBe(true);
    expect(
      policy.before(
        user([{ key: 'admin', scope: 'platform', vendorId: null }]),
      ),
    ).toBeUndefined();
  });

  it('checks the permission for everyone else, and denies guests', async () => {
    has.mockResolvedValue(true);
    const admin = user([{ key: 'admin', scope: 'platform', vendorId: null }]);
    await expect(policy.has(admin, 'roles.view')).resolves.toBe(true);
    expect(has).toHaveBeenCalledWith(admin.id, 'roles.view');
    await expect(policy.has(null, 'roles.view')).resolves.toBe(false);
  });

  it('keeps vendor accounts out of admin routes, even with the permission', async () => {
    has.mockResolvedValue(true);
    const vendorAdmin = user([
      { key: 'vendor_admin', scope: 'vendor', vendorId: 'v1' },
    ]);
    const admin = user([{ key: 'admin', scope: 'platform', vendorId: null }]);
    await expect(
      policy.has(vendorAdmin, 'bookings.view', true),
    ).rejects.toThrow('This is for GoCabxi staff');
    await expect(policy.has(vendorAdmin, 'bookings.view', false)).resolves.toBe(
      true,
    );
    await expect(policy.has(admin, 'bookings.view', true)).resolves.toBe(true);
    has.mockResolvedValue(false);
    await expect(policy.has(vendorAdmin, 'pricing.edit', true)).resolves.toBe(
      false,
    );
  });
});
