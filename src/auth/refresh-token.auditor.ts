import { AuthenticationEvents } from '@nestjs/authentication';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type { Subscription } from 'rxjs';
import { AuditService } from '../audit/audit.service.js';

/**
 * A reused refresh token means one was copied: the package revokes that
 * sign-in. Record it in the audit log and warn, so it can be investigated.
 */
@Injectable()
export class RefreshTokenAuditor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Authentication');
  private subscription?: Subscription;

  constructor(
    private readonly events: AuthenticationEvents,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.subscription = this.events.events$.subscribe((event) => {
      if (event.type !== 'refresh-token-reused') return;
      this.logger.warn(
        `Refresh token reused for user ${event.userId}: that sign-in was revoked`,
      );
      this.audit
        .record({
          action: 'auth.refresh_token_reused',
          module: 'auth',
          result: 'failure',
          entityType: 'user',
          entityId: event.userId,
          metadata: { tokenFamilyId: event.tokenFamilyId },
        })
        .catch((error: unknown) =>
          this.logger.error('Could not audit refresh token reuse', error),
        );
    });
  }

  onModuleDestroy() {
    this.subscription?.unsubscribe();
  }
}
