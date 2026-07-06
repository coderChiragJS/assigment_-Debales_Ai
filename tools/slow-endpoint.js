// Demo helper (not part of the app) — a downstream endpoint that responds slowly,
// giving you a window to kill the worker MID-JOB for the crash-recovery demo.
//
//   node tools/slow-endpoint.js         # listens on :9100, 6s delay
//   DELAY_MS=8000 node tools/slow-endpoint.js
//
// Point a rule's webhook action at http://127.0.0.1:9100 (timeoutMs > DELAY_MS),
// fire a matching event, then Ctrl+C the app while the action is in-flight.
const http = require('http');
const DELAY_MS = Number(process.env.DELAY_MS || 6000);
let hits = 0;
http
  .createServer((req, res) => {
    const n = ++hits;
    console.log(`[slow-endpoint] hit #${n} ${req.method} ${req.url} -> responding in ${DELAY_MS}ms`);
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, hit: n }));
      console.log(`[slow-endpoint] responded to hit #${n}`);
    }, DELAY_MS);
  })
  .listen(9100, '127.0.0.1', () =>
    console.log(`[slow-endpoint] listening on http://127.0.0.1:9100 (delay ${DELAY_MS}ms)`),
  );
