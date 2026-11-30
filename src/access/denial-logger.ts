import { AuthorizationEvents } from '@nestjs/authorization';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type { Subscription } from 'rxjs';
import type { AuthUser } from '../auth/auth-user.js';

/** Logs which check refused whom: the 403 body itself doesn't say. */
@Injectable()
export class DenialLogger implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Authorization');
  private subscription?: Subscription;

  constructor(private readonly events: AuthorizationEvents) {}

  onModuleInit() {
    this.subscription = this.events.events$.subscribe((event) => {
      const user = event.user as AuthUser | null;
      this.logger.warn(
        `Denied ${event.policy}.${event.ability} (${event.reason}) for user ${user?.id ?? 'guest'}`,
      );
    });
  }

  onModuleDestroy() {
    this.subscription?.unsubscribe();
  }
}
