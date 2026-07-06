import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  AutomationRule,
  AutomationRuleSchema,
} from '../database/schemas/automation-rule.schema';
import { RulesController } from './rules.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: AutomationRule.name, schema: AutomationRuleSchema },
    ]),
  ],
  controllers: [RulesController],
  exports: [MongooseModule],
})
export class RulesModule {}
