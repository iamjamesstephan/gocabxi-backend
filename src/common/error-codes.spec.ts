import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { errorCode } from './api-exception.filter.js';
import { ERROR_CODE_PATTERNS, ERROR_CODES } from './error-codes.js';

/** Every `throw new XException('literal')` message in src/. */
function thrownMessages(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      found.push(...thrownMessages(path));
    } else if (name.endsWith('.ts') && !name.endsWith('.spec.ts')) {
      const source = readFileSync(path, 'utf8');
      const re = /new \w+Exception\(\s*(['"`])((?:\\.|(?!\1).)*?)\1/gs;
      for (const m of source.matchAll(re)) {
        found.push(m[1] === '`' ? m[2].replace(/\s+/g, ' ') : m[2]);
      }
    }
  }
  return found;
}

const templates = new Set(ERROR_CODE_PATTERNS.map(([t]) => t));

describe('error codes', () => {
  it('gives every message the API throws a code', () => {
    const missing = thrownMessages(join(import.meta.dirname, '..')).filter(
      (m) => !(m in ERROR_CODES) && !templates.has(m),
    );
    expect(missing).toEqual([]);
  });

  it('uses UPPER_SNAKE_CASE codes', () => {
    const codes = [
      ...Object.values(ERROR_CODES),
      ...ERROR_CODE_PATTERNS.map(([, , c]) => c),
    ];
    for (const code of codes) expect(code).toMatch(/^[A-Z][A-Z0-9_]+$/);
  });

  it('matches exact messages and messages with values', () => {
    expect(errorCode(409, 'This booking is not awaiting payment')).toBe(
      'BOOKING_NOT_AWAITING_PAYMENT',
    );
    expect(
      errorCode(409, 'A booking that is confirmed cannot become cancelled'),
    ).toBe('BOOKING_CANNOT_CANCEL');
    expect(errorCode(404, 'Role "x" not found')).toBe('ROLE_NOT_FOUND');
    expect(errorCode(409, '₹340.5 is still due')).toBe('BALANCE_DUE');
  });

  it('falls back by status, and marks validation errors', () => {
    expect(errorCode(400, ['email must be an email'])).toBe(
      'VALIDATION_FAILED',
    );
    expect(errorCode(404, 'Cannot GET /api/v1/nope')).toBe('NOT_FOUND');
    expect(errorCode(403, 'Forbidden resource')).toBe('FORBIDDEN');
    expect(errorCode(418, 'teapot')).toBe('BAD_REQUEST');
  });
});
