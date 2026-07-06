import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export enum WebhookEventStatus {
  RECEIVED = 'RECEIVED',
  PROCESSING = 'PROCESSING',
  SUCCESS = 'SUCCESS',
  FAILED = 'FAILED',
}

@Schema({ timestamps: true })
export class WebhookEvent extends Document {
  @Prop({ required: true, index: true })
  tenantId: string;

  @Prop({ required: true, index: true })
  eventId: string; // Deduplication ID from webhook client

  @Prop({ required: true })
  source: string; // e.g., 'shopify', 'stripe'

  @Prop({ required: true })
  eventType: string; // e.g., 'order.created'

  @Prop({ type: Object, required: true })
  payload: Record<string, any>;

  @Prop({
    required: true,
    enum: WebhookEventStatus,
    default: WebhookEventStatus.RECEIVED,
  })
  status: WebhookEventStatus;

  @Prop()
  error?: string;
}

export const WebhookEventSchema = SchemaFactory.createForClass(WebhookEvent);
WebhookEventSchema.index({ tenantId: 1, eventId: 1 }, { unique: true });
