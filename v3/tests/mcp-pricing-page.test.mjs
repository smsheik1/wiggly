import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const page = readFileSync(new URL('../features/discovery/McpSetupPage.tsx', import.meta.url), 'utf8');

test('public MCP pricing discloses charges, credit terms, refunds and contact', () => {
  assert.match(page, /href="#pricing"/);
  assert.match(page, /id="pricing"/);
  assert.match(page, /\$19[\s\S]*USD \/ month/);
  assert.match(page, /\$19[\s\S]*USD one time/);
  assert.match(page, /1,900 credits each billing cycle/);
  assert.match(page, /renews each month/);
  assert.match(page, /Only unused credits are eligible for a refund within 7 days of purchase/);
  assert.match(page, /mailto:support@wiggly\.agentenamel\.com/);
  assert.match(page, /action="https:\/\/formspree\.io\/f\/myejnwjn" method="POST"/);
  assert.match(page, /name="email" type="email"[^>]*required/);
  assert.match(page, /name="message" required/);
});
