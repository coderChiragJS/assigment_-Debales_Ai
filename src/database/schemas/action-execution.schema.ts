import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export enum ActionExecutionStatus {
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
  SUCCESS = 'SUCCESS',
  FAILED = 'FAILED',
}

@Schema({ timestamps: true })
export class ActionExecution extends Document {
  @Prop({ required: true, index: true })
  tenantId: string;

  @Prop({
    type: Types.ObjectId,
    ref: 'RuleExecution',
    required: true,
    index: true,
  })
  ruleExecutionId: Types.ObjectId;

  @Prop({ required: true })
  actionId: string; // The specific action configuration ID within the rule

  @Prop({ required: true })
  type: string; // webhook, email, slack

  @Prop({ type: Object, required: true })
  config: Record<string, any>;

  @Prop({
    required: true,
    enum: ActionExecutionStatus,
    default: ActionExecutionStatus.PENDING,
  })
  status: ActionExecutionStatus;

  @Prop({ default: 0 })
  attempts: number;

  @Prop()
  error?: string;

  @Prop({ type: Object })
  response?: any;
}

export const ActionExecutionSchema =
  SchemaFactory.createForClass(ActionExecution);

// Idempotency: at most one ActionExecution per (ruleExecution, action). Combined
// with the deterministic BullMQ jobId, a re-run of the fan-out step neither
// duplicates the record nor re-enqueues a second job for the same action.
ActionExecutionSchema.index({ ruleExecutionId: 1, actionId: 1 }, { unique: true });
