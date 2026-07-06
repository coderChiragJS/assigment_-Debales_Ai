import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  WebhookEvent,
  WebhookEventStatus,
} from '../../database/schemas/webhook-event.schema';
import {
  RuleExecution,
  RuleExecutionStatus,
} from '../../database/schemas/rule-execution.schema';
import {
  ActionExecution,
  ActionExecutionStatus,
} from '../../database/schemas/action-execution.schema';
import { getNestedValue } from '../../rules/rules.engine';

function renderTemplate(template: string, context: any): string {
  if (!template) return '';
  return template.replace(
    /\{\{([^}]+)\}\}/g,
    (_match: string, path: string) => {
      const value = getNestedValue(context, path.trim());
      return value !== undefined ? String(value) : '';
    },
  );
}

@Processor('action-execution')
export class ActionProcessor extends WorkerHost {
  constructor(
    @InjectModel(WebhookEvent.name) private eventModel: Model<WebhookEvent>,
    @InjectModel(RuleExecution.name)
    private ruleExecModel: Model<RuleExecution>,
    @InjectModel(ActionExecution.name)
    private actionExecModel: Model<ActionExecution>,
  ) {
    super();
  }

  async process(job: Job<any, any, string>): Promise<any> {
    const { actionExecutionId, tenantId } = job.data;
    console.log(
      `[ActionProcessor] Starting action job: tenant=${tenantId}, actionExecutionId=${actionExecutionId}`,
    );

    const actionExec = await this.actionExecModel.findById(actionExecutionId);
    if (!actionExec) {
      console.error(
        `[ActionProcessor] ActionExecution not found: ${actionExecutionId}`,
      );
      return;
    }

    // 1. Idempotency Guard: Skip if already succeeded
    if (actionExec.status === ActionExecutionStatus.SUCCESS) {
      console.log(
        `[ActionProcessor] Action ${actionExecutionId} already succeeded. Skipping execution (Idempotency).`,
      );
      return { status: 'skipped', reason: 'already_completed' };
    }

    // 2. Fetch parent context for variable rendering
    const ruleExec = await this.ruleExecModel.findById(
      actionExec.ruleExecutionId,
    );
    if (!ruleExec) {
      throw new Error(
        `Parent RuleExecution not found: ${actionExec.ruleExecutionId}`,
      );
    }

    const event = await this.eventModel.findById(ruleExec.eventId);
    if (!event) {
      throw new Error(`Parent WebhookEvent not found: ${ruleExec.eventId}`);
    }

    // Update status to PROCESSING and increment attempts
    actionExec.status = ActionExecutionStatus.PROCESSING;
    actionExec.attempts += 1;
    await actionExec.save();

    try {
      let result: any = null;

      // 3. Execute actions based on type
      if (actionExec.type === 'webhook') {
        const url = actionExec.config.url as string;
        const timeoutMs = Number(actionExec.config.timeoutMs ?? 5000);
        console.log(`[ActionProcessor] Executing HTTP Webhook: POST ${url}`);

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), timeoutMs);

        try {
          const response = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Tenant-ID': tenantId,
              'X-Webhook-Event-ID': event.eventId,
            },
            body: JSON.stringify(event.payload),
            signal: controller.signal,
          });
          clearTimeout(timeout);

          const responseText = await response.text();
          let responseBody: any = responseText;
          try {
            responseBody = JSON.parse(responseText);
          } catch {
            // response was not JSON
          }

          if (!response.ok) {
            throw new Error(
              `HTTP request failed with status code ${response.status}: ${responseText.substring(0, 100)}`,
            );
          }

          result = {
            statusCode: response.status,
            data: responseBody,
          };
        } catch (err) {
          clearTimeout(timeout);
          throw err;
        }
      } else if (actionExec.type === 'slack') {
        const channel = (actionExec.config.channel as string) || '#general';
        const messageTemplate = actionExec.config.messageTemplate as string;
        const renderedMessage = renderTemplate(messageTemplate, event);
        console.log(
          `[ActionProcessor] [SLACK SIMULATOR] Channel: ${channel} | Msg: "${renderedMessage}"`,
        );

        // Simulate network delay
        await new Promise((resolve) => setTimeout(resolve, 600));

        result = {
          status: 'sent',
          channel,
          message: renderedMessage,
          simulated: true,
        };
      } else if (actionExec.type === 'email') {
        const to = actionExec.config.to as string;
        const subject = actionExec.config.subject as string;
        const bodyTemplate = actionExec.config.bodyTemplate as string;
        const renderedSubject = renderTemplate(subject, event);
        const renderedBody = renderTemplate(bodyTemplate, event);

        console.log(
          `[ActionProcessor] [EMAIL SIMULATOR] To: ${to} | Subject: "${renderedSubject}" | Body: "${renderedBody}"`,
        );

        // Simulate network delay
        await new Promise((resolve) => setTimeout(resolve, 800));

        result = {
          status: 'sent',
          recipient: to,
          subject: renderedSubject,
          body: renderedBody,
          simulated: true,
        };
      } else {
        throw new Error(`Unsupported action type: ${actionExec.type}`);
      }

      // 4. Update ActionExecution to SUCCESS
      actionExec.status = ActionExecutionStatus.SUCCESS;
      actionExec.response = result;
      actionExec.error = undefined;
      await actionExec.save();

      console.log(
        `[ActionProcessor] Action ${actionExecutionId} completed successfully.`,
      );

      // Propagate status update to parent documents
      await this.updateParentStatuses(actionExec.ruleExecutionId);

      return { status: 'success', result };
    } catch (err) {
      console.error(
        `[ActionProcessor] Action ${actionExecutionId} failed on attempt ${actionExec.attempts}: ${err.message}`,
      );

      // Update ActionExecution status to FAILED and record error
      actionExec.status = ActionExecutionStatus.FAILED;
      actionExec.error = err.message;
      await actionExec.save();

      // Propagate status update to parent documents so failure is immediately visible
      await this.updateParentStatuses(actionExec.ruleExecutionId);

      // Rethrow to let BullMQ handle retry and backoff
      throw err;
    }
  }

  private async updateParentStatuses(ruleExecutionId: any) {
    const ruleExec = await this.ruleExecModel.findById(ruleExecutionId);
    if (!ruleExec) return;

    const allActions = await this.actionExecModel.find({ ruleExecutionId });
    const statuses = allActions.map((a) => a.status);

    if (statuses.every((s) => s === ActionExecutionStatus.SUCCESS)) {
      ruleExec.status = RuleExecutionStatus.SUCCESS;
      ruleExec.error = undefined;
    } else if (statuses.some((s) => s === ActionExecutionStatus.FAILED)) {
      ruleExec.status = RuleExecutionStatus.FAILED;
      const failedAction = allActions.find(
        (a) => a.status === ActionExecutionStatus.FAILED,
      );
      ruleExec.error = failedAction?.error || 'One or more actions failed';
    } else {
      ruleExec.status = RuleExecutionStatus.PENDING_ACTIONS;
    }
    await ruleExec.save();

    // Now update WebhookEvent status
    const eventId = ruleExec.eventId;
    const eventRuleExecs = await this.ruleExecModel.find({ eventId });
    const ruleStatuses = eventRuleExecs.map((r) => r.status);

    const event = await this.eventModel.findById(eventId);
    if (event) {
      if (ruleStatuses.every((s) => s === RuleExecutionStatus.SUCCESS)) {
        event.status = WebhookEventStatus.SUCCESS;
        event.error = undefined;
      } else if (ruleStatuses.some((s) => s === RuleExecutionStatus.FAILED)) {
        event.status = WebhookEventStatus.FAILED;
        const failedRule = eventRuleExecs.find(
          (r) => r.status === RuleExecutionStatus.FAILED,
        );
        event.error =
          failedRule?.error || 'One or more automation rules failed';
      } else {
        event.status = WebhookEventStatus.PROCESSING;
      }
      await event.save();
    }
  }
}
