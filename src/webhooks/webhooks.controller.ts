import {
  Controller,
  Post,
  Body,
  Headers,
  UseGuards,
  HttpCode,
  HttpStatus,
  Get,
  BadRequestException,
  Param,
  NotFoundException,
} from '@nestjs/common';
import { SignatureGuard } from './signature.guard';
import { WebhooksService } from './webhooks.service';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  WebhookEvent,
  WebhookEventStatus,
} from '../database/schemas/webhook-event.schema';
import { RuleExecution } from '../database/schemas/rule-execution.schema';
import { ActionExecution } from '../database/schemas/action-execution.schema';
import { AutomationRule } from '../database/schemas/automation-rule.schema';
import { Tenant } from '../database/schemas/tenant.schema';
import { RedisService } from '../database/redis.service';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import * as crypto from 'crypto';

@Controller('api/webhooks')
export class WebhooksController {
  constructor(
    private webhooksService: WebhooksService,
    @InjectModel(WebhookEvent.name) private eventModel: Model<WebhookEvent>,
    @InjectModel(RuleExecution.name)
    private ruleExecModel: Model<RuleExecution>,
    @InjectModel(ActionExecution.name)
    private actionExecModel: Model<ActionExecution>,
    @InjectModel(AutomationRule.name) private ruleModel: Model<AutomationRule>,
    @InjectModel(Tenant.name) private tenantModel: Model<Tenant>,
    private redisService: RedisService,
    @InjectQueue('webhook-processing') private processingQueue: Queue,
  ) {}

  @Post('ingest')
  @UseGuards(SignatureGuard)
  @HttpCode(HttpStatus.ACCEPTED)
  async ingest(
    @Headers('x-tenant-id') tenantId: string,
    @Headers('x-webhook-event-id') eventId: string,
    @Headers('x-webhook-source') source: string,
    @Headers('x-webhook-event-type') eventType: string,
    @Body() payload: any,
  ) {
    if (!eventId || !source || !eventType) {
      throw new BadRequestException(
        'Missing required headers: x-webhook-event-id, x-webhook-source, x-webhook-event-type',
      );
    }

    const result = await this.webhooksService.ingestWebhook(
      tenantId,
      eventId,
      source,
      eventType,
      payload,
    );

    if (result.duplicated) {
      return {
        message: 'Webhook received (duplicate ignored)',
        status: 'duplicate',
        eventId: result.event?.eventId,
      };
    }

    return {
      message: 'Webhook received and enqueued for processing',
      status: 'enqueued',
      id: result.event?._id,
    };
  }

  @Get('logs')
  async getLogs(@Headers('x-tenant-id') tenantId: string) {
    if (!tenantId) {
      throw new BadRequestException('x-tenant-id header is required');
    }
    return this.eventModel
      .find({ tenantId })
      .sort({ createdAt: -1 })
      .limit(100);
  }

  @Get('logs/:id/details')
  async getDetails(
    @Headers('x-tenant-id') tenantId: string,
    @Param('id') id: string,
  ) {
    if (!tenantId) {
      throw new BadRequestException('x-tenant-id header is required');
    }
    const event = await this.eventModel.findOne({ _id: id, tenantId });
    if (!event) {
      throw new NotFoundException(`Webhook event not found: ${id}`);
    }

    const ruleExecutions = await this.ruleExecModel
      .find({ eventId: event._id, tenantId })
      .lean();

    const ruleExecutionsWithActions = await Promise.all(
      ruleExecutions.map(async (rx) => {
        const actions = await this.actionExecModel
          .find({ ruleExecutionId: rx._id, tenantId })
          .sort({ createdAt: 1 });
        const rule = await this.ruleModel.findById(rx.ruleId).select('name');
        return {
          ...rx,
          ruleName: rule ? rule.name : 'Unknown Rule',
          actions,
        };
      }),
    );

    return {
      event,
      ruleExecutions: ruleExecutionsWithActions,
    };
  }

  @Post('logs/:id/replay')
  @HttpCode(HttpStatus.OK)
  async replay(
    @Headers('x-tenant-id') tenantId: string,
    @Param('id') id: string,
  ) {
    if (!tenantId) {
      throw new BadRequestException('x-tenant-id header is required');
    }

    const event = await this.eventModel.findOne({ _id: id, tenantId });
    if (!event) {
      throw new NotFoundException(`Webhook event not found: ${id}`);
    }

    console.log(
      `[Replay] Triggered replay for event ${event.eventId} (${event._id}) of tenant ${tenantId}`,
    );

    // 1. Remove Redis deduplication key so it's not locked
    const redis = this.redisService.getClient();
    const dedupKey = `webhook:dedup:${tenantId}:${event.eventId}`;
    await redis.del(dedupKey);

    // 2. Delete existing rule executions and action executions to start clean
    const ruleExecs = await this.ruleExecModel.find({
      eventId: event._id,
      tenantId,
    });
    for (const rx of ruleExecs) {
      await this.actionExecModel.deleteMany({
        ruleExecutionId: rx._id,
        tenantId,
      });
      await rx.deleteOne();
    }

    // 3. Reset WebhookEvent state
    event.status = WebhookEventStatus.RECEIVED;
    event.error = undefined;
    await event.save();

    // 4. Re-enqueue processing job in BullMQ
    await this.processingQueue.add(
      'process-event',
      {
        eventId: event._id.toString(),
        tenantId,
      },
      {
        jobId: `process-event-${tenantId}-${event.eventId}-${Date.now()}`,
        attempts: 3,
        backoff: { type: 'exponential', delay: 3000 },
        removeOnComplete: true,
        removeOnFail: false,
      },
    );

    return {
      message: 'Webhook event re-queued for replay',
      status: 'replayed',
      id: event._id,
    };
  }

  @Post('test-trigger')
  async testTrigger(@Body() body: any) {
    const { tenantId, source, eventType, eventId, payload } = body;
    if (!tenantId || !source || !eventType || !eventId || !payload) {
      throw new BadRequestException(
        'Missing fields: tenantId, source, eventType, eventId, payload',
      );
    }

    const tenant = await this.tenantModel.findOne({ tenantId });
    if (!tenant) {
      throw new NotFoundException(`Tenant not found: ${tenantId}`);
    }

    const rawBody = JSON.stringify(payload);
    const signature = crypto
      .createHmac('sha256', tenant.webhookSecret)
      .update(Buffer.from(rawBody))
      .digest('hex');

    const port = process.env.PORT || 3000;
    const url = `http://127.0.0.1:${port}/api/webhooks/ingest`;

    console.log(
      `[Test Trigger] Dispatching mock webhook POST to ${url} with signatures...`,
    );

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': tenantId,
        'x-webhook-event-id': eventId,
        'x-webhook-source': source,
        'x-webhook-event-type': eventType,
        'x-signature': signature,
      },
      body: rawBody,
    });

    const responseText = await response.text();
    let responseBody = responseText;
    try {
      responseBody = JSON.parse(responseText);
    } catch {
      // not JSON
    }

    if (!response.ok) {
      throw new BadRequestException(
        `Local ingestion mock post failed: ${responseText}`,
      );
    }

    return {
      statusCode: response.status,
      data: responseBody,
    };
  }

  @Post('mock-receiver')
  @HttpCode(HttpStatus.OK)
  mockReceiver() {
    return {
      received: true,
      timestamp: new Date().toISOString(),
    };
  }
}
