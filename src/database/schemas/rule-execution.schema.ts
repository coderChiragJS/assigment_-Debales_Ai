import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export enum RuleExecutionStatus {
  PROCESSING = 'PROCESSING',
  PENDING_ACTIONS = 'PENDING_ACTIONS',
  SUCCESS = 'SUCCESS',
  FAILED = 'FAILED',
}

@Schema({ timestamps: true })
export class RuleExecution extends Document {
  @Prop({ required: true, index: true })
  tenantId: string;

  @Prop({
    type: Types.ObjectId,
    ref: 'WebhookEvent',
    required: true,
    index: true,
  })
  eventId: Types.ObjectId;

  @Prop({
    type: Types.ObjectId,
    ref: 'AutomationRule',
    required: true,
    index: true,
  })
  ruleId: Types.ObjectId;

  @Prop({
    required: true,
    enum: RuleExecutionStatus,
    default: RuleExecutionStatus.PROCESSING,
  })
  status: RuleExecutionStatus;

  @Prop()
  error?: string;
}

export const RuleExecutionSchema = SchemaFactory.createForClass(RuleExecution);

// Idempotency: at most one RuleExecution per (event, rule). If the
// webhook-processing job is retried after a worker crash, the upsert in
// WebhookProcessor resolves to the existing document instead of duplicating it.
RuleExecutionSchema.index({ eventId: 1, ruleId: 1 }, { unique: true });
