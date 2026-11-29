import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service.js';

/** Global: any module can inject AuditService to record privileged actions. */
@Global()
@Module({
  providers: [AuditService],
  exports: [AuditService],
})
export class AuditModule {}
