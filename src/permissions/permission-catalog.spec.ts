import { DEFAULT_ROLE_PERMISSIONS } from './default-role-permissions.js';
import { PERMISSIONS } from './permission-catalog.js';

describe('permission catalog', () => {
  it('has unique keys of the form module.action', () => {
    const keys = PERMISSIONS.map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const p of PERMISSIONS) {
      expect(p.key).toBe(`${p.module}.${p.action}`);
      expect(p.description.length).toBeGreaterThan(0);
    }
  });

  it('only lists known permissions in role defaults, without duplicates', () => {
    const known = new Set<string>(PERMISSIONS.map((p) => p.key));
    for (const [role, keys] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
      expect(new Set(keys).size, role).toBe(keys.length);
      for (const key of keys)
        expect(known.has(key), `${role}: ${key}`).toBe(true);
    }
  });

  it('keeps security-critical permissions away from non-super-admin roles', () => {
    const critical = [
      'roles.create',
      'roles.edit',
      'roles.delete',
      'settings.configure',
      'audit_logs.view',
      'audit_logs.export',
    ];
    for (const keys of Object.values(DEFAULT_ROLE_PERMISSIONS)) {
      for (const key of critical) expect(keys).not.toContain(key);
    }
  });
});
