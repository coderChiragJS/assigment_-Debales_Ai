import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  WebhookEvent,
  WebhookEventStatus,
} from '../../database/schemas/webhook-event.schema';
import { AutomationRule } from '../../database/schemas/automation-rule.schema';
import {
  RuleExecution,
  RuleExecutionStatus,
} from '../../database/schemas/rule-execution.schema';
import {
  ActionExecution,
  ActionExecutionStatus,
} from '../../database/schemas/action-execution.schema';
import { evaluateCondition } from '../../rules/rules.engine';
import { InjectQueue } from '@nestjs/bullmq';

@Processor('webhook-processing')
export class WebhookProcessor extends WorkerHost {
  constructor(
    @InjectModel(WebhookEvent.name) private eventModel: Model<WebhookEvent>,
    @InjectModel(AutomationRule.name) private ruleModel: Model<AutomationRule>,
    @InjectModel(RuleExecution.name)
    private ruleExecModel: Model<RuleExecution>,
    @InjectModel(ActionExecution.name)
    private actionExecModel: Model<ActionExecution>,
    @InjectQueue('action-execution') private actionQueue: Queue,
  ) {
    super();
  }

  async process(job: Job<any, any, string>): Promise<any> {
    const { eventId, tenantId } = job.data;
    console.log(
      `[WebhookProcessor] Processing event job: tenant=${tenantId}, eventId=${eventId}`,
    );

    const event = await this.eventModel.findById(eventId);
    if (!event) {
      console.error(
        `[WebhookProcessor] WebhookEvent not found in MongoDB: ${eventId}`,
      );
      return;
    }

    event.status = WebhookEventStatus.PROCESSING;
    await event.save();

    try {
      // Find matching active rules
      const rules = await this.ruleModel.find({
        tenantId,
        source: event.source,
        eventType: event.eventType,
        isActive: true,
      });

      console.log(
        `[WebhookProcessor] Found ${rules.length} active rules matching trigger: source=${event.source}, eventType=${event.eventType} for tenant=${tenantId}`,
      );

      let matchedAnyRule = false;
      let ruleExecutionsCount = 0;

      for (const rule of rules) {
        // Evaluate conditions
        let allConditionsPassed = true;
        for (const cond of rule.conditions) {
          if (!evaluateCondition(event.payload, cond)) {
            allConditionsPassed = false;
            console.log(
              `[WebhookProcessor] Rule "${rule.name}" condition failed: ${cond.field} ${cond.operator} ${cond.value}`,
            );
            break;
          }
        }

        if (!allConditionsPassed) {
          continue;
        }

        matchedAnyRule = true;
        ruleExecutionsCount++;
        console.log(
          `[WebhookProcessor] Rule "${rule.name}" conditions matched for event ID ${eventId}`,
        );

        // Get-or-create RuleExecution. Using an upsert keyed on (eventId, ruleId)
        // makes this stage idempotent: if the worker crashed after this point and
        // BullMQ recovers the stalled job, we reuse the existing document rather
        // than creating a duplicate run.
        const ruleExec = await this.ruleExecModel.findOneAndUpdate(
          { eventId: event._id, ruleId: rule._id },
          {
            $setOnInsert: {
              tenantId,
              eventId: event._id,
              ruleId: rule._id,
              status: RuleExecutionStatus.PROCESSING,
            },
          },
          { upsert: true, new: true },
        );

        // Get-or-create one ActionExecution per action, keyed on
        // (ruleExecutionId, actionId) for the same idempotency guarantee.
        const actionExecs: ActionExecution[] = [];
        for (const action of rule.actions) {
          const actionExec = await this.actionExecModel.findOneAndUpdate(
            { ruleExecutionId: ruleExec._id, actionId: action.id },
            {
              $setOnInsert: {
                tenantId,
                ruleExecutionId: ruleExec._id,
                actionId: action.id,
                type: action.type,
                config: action.config,
                status: ActionExecutionStatus.PENDING,
              },
            },
            { upsert: true, new: true },
          );
          actionExecs.push(actionExec);
        }

        // Set rule status to PENDING_ACTIONS
        ruleExec.status = RuleExecutionStatus.PENDING_ACTIONS;
        await ruleExec.save();

        // Enqueue action execution jobs
        for (const actExec of actionExecs) {
          await this.actionQueue.add(
            'execute-action',
            {
              actionExecutionId: actExec._id.toString(),
              tenantId,
            },
            {
              jobId: `execute-action-${actExec._id.toString()}`,
              attempts: 3,
              backoff: {
                type: 'exponential',
                delay: 5000,
              },
              removeOnComplete: true,
              removeOnFail: false,
            },
          );
          console.log(
            `[WebhookProcessor] Enqueued execute-action job for ActionExecution ${actExec._id}`,
          );
        }
      }

      // Update WebhookEvent status
      if (!matchedAnyRule) {
        event.status = WebhookEventStatus.SUCCESS;
      } else {
        event.status = WebhookEventStatus.PROCESSING;
      }
      await event.save();

      return {
        matchedAnyRule,
        ruleExecutionsCount,
      };
    } catch (err) {
      console.error(
        `[WebhookProcessor] Error processing webhook event: ${err.message}`,
      );
      event.status = WebhookEventStatus.FAILED;
      event.error = err.message;
      await event.save();
      throw err;
    }
  }
}
