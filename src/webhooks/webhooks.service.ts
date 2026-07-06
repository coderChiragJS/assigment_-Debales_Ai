import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  WebhookEvent,
  WebhookEventStatus,
} from '../database/schemas/webhook-event.schema';
import { RedisService } from '../database/redis.service';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';

@Injectable()
export class WebhooksService {
  constructor(
    @InjectModel(WebhookEvent.name) private eventModel: Model<WebhookEvent>,
    private redisService: RedisService,
    @InjectQueue('webhook-processing') private processingQueue: Queue,
  ) {}

  async ingestWebhook(
    tenantId: string,
    eventId: string,
    source: string,
    eventType: string,
    payload: any,
  ): Promise<{ duplicated: boolean; event: WebhookEvent | null }> {
    const redis = this.redisService.getClient();
    const dedupKey = `webhook:dedup:${tenantId}:${eventId}`;

    // 1. Redis atomic check-and-set lock (24h expiration)
    const wasSet = await redis.set(dedupKey, '1', 'EX', 86400, 'NX');

    if (!wasSet) {
      console.warn(
        `Duplicate webhook event detected in Redis: tenant=${tenantId}, eventId=${eventId}`,
      );
      const existingEvent = await this.eventModel.findOne({
        tenantId,
        eventId,
      });
      return { duplicated: true, event: existingEvent };
    }

    // 2. Database guard fallback
    const dbEvent = await this.eventModel.findOne({ tenantId, eventId });
    if (dbEvent) {
      console.warn(
        `Duplicate webhook event detected in DB: tenant=${tenantId}, eventId=${eventId}`,
      );
      return { duplicated: true, event: dbEvent };
    }

    // 3. Log event as RECEIVED
    const newEvent = await this.eventModel.create({
      tenantId,
      eventId,
      source,
      eventType,
      payload,
      status: WebhookEventStatus.RECEIVED,
    });

    // 4. Enqueue event processing job
    try {
      await this.processingQueue.add(
        'process-event',
        {
          eventId: newEvent._id.toString(),
          tenantId,
        },
        {
          jobId: `process-event-${tenantId}-${eventId}`,
          // Safe to retry: the processor is idempotent (upserts keyed on
          // event+rule / ruleExec+action), so a re-run won't duplicate work.
          attempts: 3,
          backoff: { type: 'exponential', delay: 3000 },
          removeOnComplete: true,
          removeOnFail: false,
        },
      );
      console.log(
        `Enqueued process-event job: tenant=${tenantId}, eventId=${eventId}`,
      );
    } catch (err) {
      console.error(`Failed to enqueue job in BullMQ: ${err.message}`);
      newEvent.status = WebhookEventStatus.FAILED;
      newEvent.error = `Queueing failed: ${err.message}`;
      await newEvent.save();
      throw err;
    }

    return { duplicated: false, event: newEvent };
  }
}
