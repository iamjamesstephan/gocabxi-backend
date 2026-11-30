import { PasswordHasher } from '@nestjs/authentication';
import { Injectable } from '@nestjs/common';
import { AuthUsersService } from './auth-users.service.js';

export type CredentialsCheck =
  | { ok: true; userId: string }
  | {
      ok: false;
      /** For the audit log only; the client always gets the same answer. */
      reason: 'unknown_account' | 'wrong_password' | 'no_password' | 'inactive';
      userId?: string;
    };

@Injectable()
export class CredentialsService {
  constructor(
    private readonly authUsers: AuthUsersService,
    private readonly passwordHasher: PasswordHasher,
  ) {}

  /**
   * Checks an email or mobile number and password. The hash is always checked
   * (a dummy one for an unknown account), so response time doesn't reveal
   * which accounts exist.
   */
  async verify(
    identifier: string,
    password: string,
  ): Promise<CredentialsCheck> {
    const found = await this.authUsers.findCredentials(identifier);
    const valid = await this.passwordHasher.verify(
      password,
      found?.passwordHash ?? undefined,
    );
    if (!found) return { ok: false, reason: 'unknown_account' };
    if (!found.passwordHash)
      return { ok: false, reason: 'no_password', userId: found.userId };
    if (!valid)
      return { ok: false, reason: 'wrong_password', userId: found.userId };
    if (found.status !== 'active')
      return { ok: false, reason: 'inactive', userId: found.userId };

    const rehash = this.passwordHasher.needsRehash(found.passwordHash)
      ? await this.passwordHasher.hash(password)
      : undefined;
    await this.authUsers.recordSignIn(found.userId, rehash);
    return { ok: true, userId: found.userId };
  }
}
