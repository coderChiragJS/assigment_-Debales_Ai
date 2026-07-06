import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { DatabaseModule } from '../database/database.module';
import { WebhookProcessor } from './processors/webhook.processor';
import { ActionProcessor } from './processors/action.processor';
import { MongooseModule } from '@nestjs/mongoose';
import {
  WebhookEvent,
  WebhookEventSchema,
} from '../database/schemas/webhook-event.schema';
import {
  AutomationRule,
  AutomationRuleSchema,
} from '../database/schemas/automation-rule.schema';
import {
  RuleExecution,
  RuleExecutionSchema,
} from '../database/schemas/rule-execution.schema';
import {
  ActionExecution,
  ActionExecutionSchema,
} from '../database/schemas/action-execution.schema';

@Module({
  imports: [
    DatabaseModule,
    MongooseModule.forFeature([
      { name: WebhookEvent.name, schema: WebhookEventSchema },
      { name: AutomationRule.name, schema: AutomationRuleSchema },
      { name: RuleExecution.name, schema: RuleExecutionSchema },
      { name: ActionExecution.name, schema: ActionExecutionSchema },
    ]),
    BullModule.forRoot({
      connection: {
        host: process.env.REDIS_HOST || '127.0.0.1',
        port: Number(process.env.REDIS_PORT) || 6379,
        password: process.env.REDIS_PASSWORD || undefined,
      },
    }),
    BullModule.registerQueue(
      { name: 'webhook-processing' },
      { name: 'action-execution' },
    ),
  ],
  providers: [WebhookProcessor, ActionProcessor],
  exports: [BullModule],
})
export class QueueModule {}
