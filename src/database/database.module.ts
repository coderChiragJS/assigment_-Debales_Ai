import { Module, OnApplicationShutdown } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Tenant, TenantSchema } from './schemas/tenant.schema';
import {
  WebhookEvent,
  WebhookEventSchema,
} from './schemas/webhook-event.schema';
import {
  AutomationRule,
  AutomationRuleSchema,
} from './schemas/automation-rule.schema';
import {
  RuleExecution,
  RuleExecutionSchema,
} from './schemas/rule-execution.schema';
import {
  ActionExecution,
  ActionExecutionSchema,
} from './schemas/action-execution.schema';
import { DatabaseSeeder } from './database.seeder';
import { RedisService } from './redis.service';

let mongoMemoryServer: MongoMemoryServer;

const models = MongooseModule.forFeature([
  { name: Tenant.name, schema: TenantSchema },
  { name: WebhookEvent.name, schema: WebhookEventSchema },
  { name: AutomationRule.name, schema: AutomationRuleSchema },
  { name: RuleExecution.name, schema: RuleExecutionSchema },
  { name: ActionExecution.name, schema: ActionExecutionSchema },
]);

@Module({
  imports: [
    MongooseModule.forRootAsync({
      useFactory: async () => {
        let uri = process.env.MONGODB_URI;
        if (!uri || uri === 'memory') {
          console.log('Starting In-Memory MongoDB Server...');
          mongoMemoryServer = await MongoMemoryServer.create();
          uri = mongoMemoryServer.getUri();
          console.log(`In-Memory MongoDB Server started at ${uri}`);
        }
        return {
          uri,
        };
      },
    }),
    models,
  ],
  providers: [DatabaseSeeder, RedisService],
  exports: [models, DatabaseSeeder, RedisService],
})
export class DatabaseModule implements OnApplicationShutdown {
  async onApplicationShutdown() {
    if (mongoMemoryServer) {
      console.log('Stopping In-Memory MongoDB Server...');
      await mongoMemoryServer.stop();
      console.log('In-Memory MongoDB Server stopped.');
    }
  }
}
export { Tenant, WebhookEvent, AutomationRule, RuleExecution, ActionExecution };
