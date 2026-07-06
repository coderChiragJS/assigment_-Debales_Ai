# Async Webhook Automation Engine

A high-performance, multi-tenant webhook automation engine built with **NestJS**, **BullMQ (Redis)**, and **MongoDB (Mongoose)**. It provides reliable ingestion, timing-safe signature verification, atomic duplicate prevention, asynchronous rule matching, dynamic template rendering, isolated client workspaces, and audit tracking with replay capabilities.

---

## Getting Started

### Quickstart (copy-paste)

```bash
git clone https://github.com/coderChiragJS/assigment_-Debales_Ai.git
cd assigment_-Debales_Ai
docker compose up -d          # persistent MongoDB + Redis
cp .env.example .env          # defaults already point at the containers
npm install
npm run start:dev             # seeds demo tenants + rules on first boot
# open http://localhost:3000
```

That's the whole setup. The dashboard at [http://localhost:3000](http://localhost:3000) has buttons to send webhooks, resend duplicates, simulate failures, and replay — no REST client needed.

### Prerequisites
*   **Node.js**: v18 or later
*   **Docker** (recommended): the included `docker-compose.yml` starts a persistent MongoDB + Redis with one command. No Docker? See the fallback note below.
*   **Redis is always required** (the queue lives in it). Docker provides it; without Docker, run a local Redis on `127.0.0.1:6379`.

### Setup & Run
1.  **Start infrastructure** (persistent MongoDB + Redis):
    ```bash
    docker compose up -d
    ```

2.  **Configure Environment**:
    ```bash
    cp .env.example .env
    ```
    The defaults already point at the docker-compose services:
    ```bash
    PORT=3000
    MONGODB_URI=mongodb://localhost:27017/webhook-engine
    REDIS_HOST=127.0.0.1
    REDIS_PORT=6379
    ```

3.  **Install Dependencies**:
    ```bash
    npm install
    ```

4.  **Start the Server**:
    ```bash
    npm run start:dev
    ```
    The application connects to MongoDB and Redis, seeds default tenants and rules on first boot, and starts on [http://localhost:3000](http://localhost:3000).

5.  **Open the Dashboard**:
    Navigate to [http://localhost:3000](http://localhost:3000) in your browser to view the interactive real-time management dashboard.

> **No Docker?** Redis must be running locally on `127.0.0.1:6379` either way, plus one of:
> - **(a) Quick look** — set `MONGODB_URI=memory` in `.env` for a zero-setup in-memory MongoDB (`mongodb-memory-server`, downloaded on first run). The in-memory DB is **wiped on every restart**, so this cannot demonstrate *worker-crash recovery*.
> - **(b) Full setup** — run any local MongoDB on port `27017` (e.g. `brew install mongodb-community && brew services start mongodb-community`) and keep the default `MONGODB_URI`. This persists data across restarts, so the crash-recovery demo works without Docker.

---

## Data Models

The MongoDB schema design leverages Mongoose to enforce structural integrity while allowing flexible metadata processing:

### 1. `Tenant`
Stores tenant authentication configuration and signature keys.
*   `tenantId` (String, unique): Primary lookup identifier.
*   `name` (String): Client name.
*   `webhookSecret` (String): The secret token used to verify HMAC-SHA256 signatures of incoming webhooks.

### 2. `WebhookEvent`
Logs every received event payload. Enforces a compound unique index on `{ tenantId, eventId }` to guarantee deduplication at the DB layer.
*   `tenantId` (String, indexed)
*   `eventId` (String, indexed): The transaction ID provided by external platforms.
*   `source` (String): e.g., `'shopify'`, `'stripe'`.
*   `eventType` (String): e.g., `'order.created'`, `'charge.failed'`.
*   `payload` (Object): Raw webhook JSON body.
*   `status` (Enum): `RECEIVED` -> `PROCESSING` -> `SUCCESS` or `FAILED`.
*   `error` (String, optional): Top-level routing or execution errors.

### 3. `AutomationRule`
Defines automation configurations created by tenants.
*   `tenantId` (String, indexed)
*   `name` (String)
*   `source` (String)
*   `eventType` (String)
*   `conditions` (Array): Filter expressions consisting of `{ field, operator, value }` (supporting `gt`, `lt`, `eq`, `contains`, `exists`).
*   `actions` (Array): Tasks to trigger: `{ id, type, config }` (where type can be `webhook`, `slack`, or `email`).
*   `isActive` (Boolean)

### 4. `RuleExecution` & `ActionExecution`
Track async runs, providing transparency for audits.
*   `ruleExecutionId` connects RuleExec to the webhook event.
*   `ActionExecution` tracks the execution of each individual action in a rule (e.g., config, attempts, response JSON, and execution errors). This design decouples actions so that one failed action can be retried without re-running other actions in the same rule.

---

## Queue Design

The engine leverages **BullMQ** with Redis to run heavy computations outside the HTTP request loop:

```
               [Ingest Endpoint]
                       |  (Atomic SET NX EX)
                       v
            [webhook-processing Queue]
                       |
               (WebhookProcessor)
                       |
         (Query Rules -> Match Conditions)
                       |
                       v
            [action-execution Queue]
                       |
               (ActionProcessor)
              /        |        \
      (Webhook)     (Slack)     (Email)
```

1.  **Ingestion Deduplication**: An atomic check-and-set operation (`SET NX EX`) is run in Redis for key `webhook:dedup:<tenantId>:<eventId>` (expires in 24h). If it fails, the HTTP server returns immediately without writing to the database or scheduling jobs.
2.  **Job Enqueuing**: Events are enqueued as `process-event` jobs with a custom `jobId: process-event-<tenantId>-<eventId>`. BullMQ automatically discards duplicates if a duplicate job is enqueued before the worker processes it.
3.  **Rule Processor**: Evaluates conditions. If matched, it enqueues one job per action into the `action-execution` queue with `jobId: execute-action-<actionExecutionId>`. This stage is **idempotent**: `RuleExecution` and `ActionExecution` records are created via `findOneAndUpdate({ upsert })` keyed on `(eventId, ruleId)` and `(ruleExecutionId, actionId)` respectively, backed by unique DB indexes. So if the worker crashes mid-fan-out and BullMQ recovers the stalled job, the re-run reuses the existing records and the deterministic `execute-action-<id>` jobId instead of duplicating runs or double-firing actions.
4.  **Idempotency & Worker Crash Recovery**:
    *   If a worker crashes mid-job, BullMQ will release the job lock and re-queue it after the lock times out.
    *   To prevent duplicate action executions upon retry, the `ActionProcessor` checks the `status` of the `ActionExecution` in MongoDB. If it is already marked `SUCCESS`, it immediately skips execution and returns.
5.  **Downstream Failure & Backoff**: If an action fails (e.g., connection timeout), the processor updates the database status and throws an error. BullMQ handles retries with **exponential backoff** (configured for 3 attempts with 5s base delay).

---

## Simulate a Webhook

Every ingest is verified with an HMAC-SHA256 signature over the raw body. Pick whichever method is easiest — all four are equivalent.

**Seeded tenants:** `tenant_acme` (secret `shopify_secret_acme`) · `tenant_bolt` (`saas_secret_bolt`) · `tenant_enterprise` (`enterprise_secret_123`).

### Option A — Dashboard (easiest, no terminal)
Open [http://localhost:3000](http://localhost:3000), pick a tenant (default **Acme Corp**), and click **Shopify VIP Order Created**. The event appears in the table within ~1s and runs its rule (Slack + webhook actions). Click the row to see per-action results.

### Option B — Test script (runs assertions)
```bash
npm run simulate      # (= node simulate-webhook.js)
```
Sends a valid VIP order, a duplicate of it, and a bad-signature request, then reads the logs back — printing ✓/✗ for each.

### Option C — curl, no signature math
`/api/webhooks/test-trigger` signs the payload for you server-side, so you can send anything without hashing:
```bash
curl -X POST http://localhost:3000/api/webhooks/test-trigger \
  -H "Content-Type: application/json" \
  -d '{"tenantId":"tenant_acme","source":"shopify","eventType":"order.created","eventId":"demo-1","payload":{"order_id":"ord_1","total_price":650,"email":"vip@acme.com"}}'
```

### Option D — curl against the real signed endpoint (production-shaped)
The real endpoint requires a valid `x-signature = HMAC-SHA256(webhookSecret, rawBody)` matching the **exact** bytes you send. Generate one for your body:
```bash
node -e 'console.log(require("crypto").createHmac("sha256","shopify_secret_acme").update(process.argv[1]).digest("hex"))' \
  '{"order_id":"ord_999","total_price":650}'
```
Then send it (the `-d` body must be byte-identical to what you signed):
```bash
curl -X POST http://localhost:3000/api/webhooks/ingest \
  -H "Content-Type: application/json" \
  -H "x-tenant-id: tenant_acme" \
  -H "x-webhook-event-id: demo-2" \
  -H "x-webhook-source: shopify" \
  -H "x-webhook-event-type: order.created" \
  -H "x-signature: <paste hash from above>" \
  -d '{"order_id":"ord_999","total_price":650}'
```
A wrong or missing signature is rejected with **401** before the database is touched.

---

## Trigger a Failure and Replay It

### Via the dashboard (easiest)
1. Click **Simulate Action Failure** — creates a rule whose webhook action points at a dead port (`http://127.0.0.1:9999`) and fires a matching event.
2. Within a few seconds the row turns **FAILED** (after BullMQ exhausts 3 retries with exponential backoff). Click it to see the connection error and the attempt count.
3. Click **Replay** on the row. The engine deletes the Redis dedup key, purges old execution logs, resets status, and re-enqueues the job — watch it run again.

### Via curl
```bash
# 1. Create a rule whose action points at a dead endpoint
curl -X POST http://localhost:3000/api/rules \
  -H "Content-Type: application/json" -H "x-tenant-id: tenant_acme" \
  -d '{"name":"Dead Endpoint","source":"shopify","eventType":"order.fail","conditions":[],"actions":[{"id":"dead","type":"webhook","config":{"url":"http://127.0.0.1:9999/dead","timeoutMs":2000}}]}'

# 2. Fire a matching event (self-signing helper)
curl -X POST http://localhost:3000/api/webhooks/test-trigger \
  -H "Content-Type: application/json" \
  -d '{"tenantId":"tenant_acme","source":"shopify","eventType":"order.fail","eventId":"fail-1","payload":{"order_id":"x","total_price":10}}'

# 3. List logs to get the event _id, then replay it
curl http://localhost:3000/api/webhooks/logs -H "x-tenant-id: tenant_acme"
curl -X POST http://localhost:3000/api/webhooks/logs/<EVENT_ID>/replay -H "x-tenant-id: tenant_acme"
```

---

## Loom Video Recording Guide (5-10 Minutes)

Here is how you can demonstrate the complete system workflow in a video walkthrough:

1.  **Fast Acknowledge & Webhook Log (2 mins)**:
    *   Open the dashboard on `http://localhost:3000/` and show the selected tenant (`Acme Corp`).
    *   Click the **Shopify VIP Order Created** button. Show that the event appears in the table within 1-2 seconds.
    *   Explain that the HTTP call returned `202 Accepted` immediately, and the rule evaluation and Slack/Webhook actions were processed asynchronously in BullMQ.
    *   Click the row to open the detailed drawer and display the successful status of both actions (Slack message generated, mock Webhook POST succeeded).

2.  **Deduplication (2 mins)**:
    *   Click the **Re-Send Last Webhook** button (which sends the exact same `eventId` and payload).
    *   Show that the API responds with `status: "duplicate"` and **no new row is added** to the table — the existing event is returned untouched and NO downstream rule executions or actions are re-run.
    *   Point out that this is protected twice: first by the atomic `SET NX` lock in Redis during ingestion, and second by a unique compound database index.

3.  **Worker Crash & Interruption Recovery (2 mins)**:
    *   Explain how the worker is designed to survive crashes.
    *   Mention that BullMQ maintains active job locks. If the process crashes mid-job, BullMQ releases the lock and retries the job.
    *   Show the **Idempotency Guard**: Explain that if a rule has multiple actions, and the worker restarts after executing Action A but before Action B, the processor checks the MongoDB execution log on retry, skips Action A, and executes only Action B.

4.  **Failure Logging & Replay (2 mins)**:
    *   Click the **Simulate Action Failure** button (which runs a webhook rule pointing to a dead port `http://127.0.0.1:9999`).
    *   Wait a few seconds for BullMQ to attempt the dispatches, and point out the `FAILED` status row.
    *   Click the row to open the detailed drawer. Show the connection refused error message and show the attempt count (indicating retries took place).
    *   Click the **Replay Webhook** button. Explain that the system clears the duplicate key in Redis, purges old execution logs, resets the status, and enqueues a fresh job to the queue. Watch it attempt to process again.

5.  **Engineering Highlights (2 mins)**:
    *   Walk through the [SignatureGuard](src/webhooks/signature.guard.ts) in the code. Highlight the timing-safe comparison which prevents timing side-channel attacks.
    *   Explain the state propagation logic where action outcomes dynamically aggregate up to update the overall event status.

---

## The Scaling Question

### Context
*   **Enterprise Tenant Load**: 500,000 Shopify orders/day.
*   **Webhooks**: 3 webhooks per order = 1,500,000 webhook events/day.
*   *Correction/Clarification*: The prompt text says "500,000 orders... That is ~1,500 webhook events per day" - this is likely a typo of 500 orders/day (which yields 1,500 webhooks) or 1,500,000 webhooks. We will address both scenarios, focusing on the high-scale **1,500,000 events/day** with **10x spikes (15,000,000 events/day)**.

Average throughput: **~17.3 webhooks/sec**.
10x Flash Sale Spike: **~173 webhooks/sec**.

---

### Where the Current Design Breaks First (Bottlenecks)

Under a flash sale spike of **173 webhooks/sec**, the system will fail in this order:

#### 1. MongoDB Write Saturation during Ingestion
*   **The Issue**: For every incoming webhook, the ingestion controller does a synchronous MongoDB `findOne` and `create` write to log the event as `RECEIVED` before returning the HTTP response.
*   **Impact**: Under 173 events/sec, write locks and CPU on MongoDB will spike. Node's single-threaded event loop will block waiting for MongoDB disk writes. Webhook response times will degrade from <5ms to >500ms.
*   **Failure Mode**: External webhook deliverers (like Shopify) have a strict 5-second timeout. If the database locks up and response times exceed 5s, Shopify will terminate the connection, mark the webhook as failed, and retry it later. This amplifies the load, leading to a cascading failure (denial of service).
*   **Measurement**: Measure the API endpoint response latency using APM tools (e.g. Datadog) and correlate it with MongoDB CPU usage, write queue depth, and disk write operations per second (IOPS).

#### 2. Duplicate Check Database Queries
*   **The Issue**: We do a DB-lookup fallback `findOne` checking for duplicate event IDs.
*   **Impact**: Under high load, performing a secondary database read on every ingestion request is highly redundant and consumes valuable database connection pool threads.

#### 3. Single Redis Node CPU Saturation
*   **The Issue**: Redis is single-threaded. Running both the lock checks (`SET NX`) and the BullMQ job scheduling on a single Redis core will saturate Redis CPU.
*   **Measurement**: Monitor Redis CPU usage and queue command latencies.

---

### What to Change and in What Order

To scale the engine to handle spikes of 15,000,000 events/day (173+ webhooks/sec), we should implement these architectural changes:

#### Step 1: Ingestion Decoupling (Buffer Writes)
*   **Action**: Modify the ingestion endpoint so that it does **NOT** write to MongoDB.
*   **Detail**: When a webhook arrives:
    1.  Perform the fast check-and-set in Redis (memory operation, takes <1ms).
    2.  Enqueue the raw event payload directly into the BullMQ queue.
    3.  Acknowledge `202 Accepted` immediately.
*   **Why**: Redis can handle 50,000+ commands/sec. Bypassing MongoDB on ingestion protects the HTTP listener from database latency. The background workers will handle inserting the webhook event into MongoDB, evaluating rules, and logging. If the database is slow, the queue acts as an elastic buffer, absorbing spikes without failing HTTP requests.

#### Step 2: Streamline Deduplication
*   **Action**: Eliminate the redundant `findOne` check from the ingestion controller. Rely 100% on the Redis lock. Use MongoDB's unique compound index as a safety net during processing rather than ingestion.
*   **Why**: Decreases database read queries by 50% during ingestion.

#### Step 3: MongoDB Optimization & Sharding
*   **Action**:
    1.  **Write Buffering / Bulk Inserts**: Workers can buffer event status logging and execute them in bulk (e.g., writing every 50ms using MongoDB `bulkWrite`) rather than doing individual writes.
    2.  **Sharding**: Shard the `WebhookEvent` and `ActionExecution` collections by a hash of `tenantId` + `eventId`.
*   **Why**: Distributes the write load across multiple MongoDB nodes, ensuring database capacity scales linearly with tenant growth.

#### Step 4: Redis Queue Isolation & Clustering
*   **Action**: Separate the Redis clusters. Use one Redis Cluster for deduplication keys (which are simple key-value pairs with TTL) and a separate Redis Cluster/Sentinel dedicated to BullMQ job queues.
*   **Why**: Prevents BullMQ scripts (which evaluate heavy Lua code) from contending with ingestion deduplication.

#### Step 5: Multi-Tenant Queue Segregation (Fairness)
*   **Action**: Configure BullMQ **Group Queues** (using `tenantId` as the job group key). Limit maximum worker concurrency per group.
*   **Why**: Under a flash sale, Tenant A might drop 500,000 webhooks in a few minutes. Without queue segregation, Tenant A's jobs will flood the queue, starving Tenant B of resources. Tenant isolation must be maintained at the processing layer, not just the data layer.
