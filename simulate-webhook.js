const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const BASE_URL = `http://127.0.0.1:${PORT}`;

// Config for Acme Corp (Shopify Merchant)
const TENANT_ID = 'tenant_acme';
const SECRET = 'shopify_secret_acme';

function computeSignature(payload, secret) {
  return crypto
    .createHmac('sha256', secret)
    .update(JSON.stringify(payload))
    .digest('hex');
}

async function runTests() {
  console.log('=== RUNNING WEBHOOK ENGINE INTEGRATION TESTS ===\n');

  // Test Case 1: Valid Ingestion (VIP Order, $650)
  const eventId1 = `test_vip_ord_${Date.now()}`;
  const payload1 = { order_id: 'ord_1001', total_price: 650, email: 'vip@acme.com' };
  const signature1 = computeSignature(payload1, SECRET);

  console.log(`[TEST 1] Sending valid VIP order: ${eventId1}...`);
  try {
    const res = await fetch(`${BASE_URL}/api/webhooks/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': TENANT_ID,
        'x-webhook-event-id': eventId1,
        'x-webhook-source': 'shopify',
        'x-webhook-event-type': 'order.created',
        'x-signature': signature1,
      },
      body: JSON.stringify(payload1),
    });

    const body = await res.json();
    console.log(`Response (HTTP ${res.status}):`, body);
    if (res.status === 202) {
      console.log('✓ Ingest success! Event accepted.');
    } else {
      console.error('✗ Ingest failed.');
    }
  } catch (err) {
    console.error('Network Error:', err.message);
  }

  console.log('\n----------------------------------------\n');

  // Test Case 2: Duplicate Ingestion (Resending eventId1)
  console.log(`[TEST 2] Resending duplicate VIP order: ${eventId1}...`);
  try {
    const res = await fetch(`${BASE_URL}/api/webhooks/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': TENANT_ID,
        'x-webhook-event-id': eventId1,
        'x-webhook-source': 'shopify',
        'x-webhook-event-type': 'order.created',
        'x-signature': signature1,
      },
      body: JSON.stringify(payload1),
    });

    const body = await res.json();
    console.log(`Response (HTTP ${res.status}):`, body);
    if (body.status === 'duplicate') {
      console.log('✓ Duplicate correctly identified and ignored!');
    } else {
      console.error('✗ Duplicate not correctly handled.');
    }
  } catch (err) {
    console.error('Network Error:', err.message);
  }

  console.log('\n----------------------------------------\n');

  // Test Case 3: Invalid HMAC Signature
  const eventId3 = `test_bad_sig_${Date.now()}`;
  const payload3 = { order_id: 'ord_1002', total_price: 300 };
  const badSignature = 'invalid_hmac_signature_value';

  console.log(`[TEST 3] Sending event with invalid signature...`);
  try {
    const res = await fetch(`${BASE_URL}/api/webhooks/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': TENANT_ID,
        'x-webhook-event-id': eventId3,
        'x-webhook-source': 'shopify',
        'x-webhook-event-type': 'order.created',
        'x-signature': badSignature,
      },
      body: JSON.stringify(payload3),
    });

    const body = await res.json();
    console.log(`Response (HTTP ${res.status}):`, body);
    if (res.status === 401) {
      console.log('✓ Request correctly rejected with 401 Unauthorized!');
    } else {
      console.error('✗ Request was not rejected correctly.');
    }
  } catch (err) {
    console.error('Network Error:', err.message);
  }

  console.log('\n----------------------------------------\n');

  // Test Case 4: Fetch Webhook Log
  console.log(`[TEST 4] Fetching logs list for tenant: ${TENANT_ID}...`);
  try {
    const res = await fetch(`${BASE_URL}/api/webhooks/logs`, {
      headers: {
        'x-tenant-id': TENANT_ID,
      },
    });

    const logs = await res.json();
    console.log(`Logs found: ${logs.length}`);
    const latest = logs.find((l) => l.eventId === eventId1);
    if (latest) {
      console.log(`✓ Event ${eventId1} found in logs! Current status: ${latest.status}`);
    } else {
      console.error(`✗ Event ${eventId1} not found in logs.`);
    }
  } catch (err) {
    console.error('Network Error:', err.message);
  }

  console.log('\n=== TESTS COMPLETED ===');
}

// Run if called directly
runTests();
