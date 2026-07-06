import {
  Controller,
  Get,
  Post,
  Body,
  Headers,
  BadRequestException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AutomationRule } from '../database/schemas/automation-rule.schema';

@Controller('api/rules')
export class RulesController {
  constructor(
    @InjectModel(AutomationRule.name) private ruleModel: Model<AutomationRule>,
  ) { }

  @Get()
  async getRules(@Headers('x-tenant-id') tenantId: string) {
    if (!tenantId) {
      throw new BadRequestException('x-tenant-id header is required');
    }
    return this.ruleModel.find({ tenantId }).sort({ createdAt: -1 });
  }

  @Post()
  async createRule(
    @Headers('x-tenant-id') tenantId: string,
    @Body() body: any,
  ) {
    if (!tenantId) {
      throw new BadRequestException('x-tenant-id header is required');
    }
    const { name, source, eventType, conditions, actions } = body;
    if (!name || !source || !eventType) {
      throw new BadRequestException(
        'Missing required fields: name, source, eventType',
      );
    }
    return this.ruleModel.create({
      tenantId,
      name,
      source,
      eventType,
      conditions: conditions || [],
      actions: actions || [],
      isActive: true,
    });
  }
}
