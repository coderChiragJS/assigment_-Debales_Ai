import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export interface RuleCondition {
  field: string; // e.g., 'payload.total_price'
  operator: 'eq' | 'gt' | 'lt' | 'contains' | 'exists';
  value: any;
}

export interface RuleAction {
  id: string; // unique action ID in the scope of this rule
  type: 'webhook' | 'email' | 'slack';
  config: Record<string, any>;
}

@Schema({ timestamps: true })
export class AutomationRule extends Document {
  @Prop({ required: true, index: true })
  tenantId: string;

  @Prop({ required: true })
  name: string;

  @Prop({ required: true, index: true })
  source: string; // e.g. shopify

  @Prop({ required: true, index: true })
  eventType: string; // e.g. order.created

  @Prop({ type: Array, default: [] })
  conditions: RuleCondition[];

  @Prop({ type: Array, default: [] })
  actions: RuleAction[];

  @Prop({ default: true })
  isActive: boolean;
}

export const AutomationRuleSchema =
  SchemaFactory.createForClass(AutomationRule);
