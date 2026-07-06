import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { DatabaseModule } from '../database/database.module';
import { WebhooksController } from './webhooks.controller';
import { WebhooksService } from './webhooks.service';
import { BullModule } from '@nestjs/bullmq';
import {
  WebhookEvent,
  WebhookEventSchema,
} from '../database/schemas/webhook-event.schema';
import {
  RuleExecution,
  RuleExecutionSchema,
} from '../database/schemas/rule-execution.schema';
import {
  ActionExecution,
  ActionExecutionSchema,
} from '../database/schemas/action-execution.schema';
import {
  AutomationRule,
  AutomationRuleSchema,
} from '../database/schemas/automation-rule.schema';
import { Tenant, TenantSchema } from '../database/schemas/tenant.schema';

@Module({
  imports: [
    DatabaseModule,
    MongooseModule.forFeature([
      { name: WebhookEvent.name, schema: WebhookEventSchema },
      { name: RuleExecution.name, schema: RuleExecutionSchema },
      { name: ActionExecution.name, schema: ActionExecutionSchema },
      { name: AutomationRule.name, schema: AutomationRuleSchema },
      { name: Tenant.name, schema: TenantSchema },
    ]),
    BullModule.registerQueue({
      name: 'webhook-processing',
    }),
  ],
  controllers: [WebhooksController],
  providers: [WebhooksService],
  exports: [WebhooksService, BullModule],
})
export class WebhooksModule {}
