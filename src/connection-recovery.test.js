import test from 'node:test';
import assert from 'node:assert/strict';
import { reconnectDelay, requiresPairing } from './whatsapp-reconnect.js';
import { createReadRefreshCooldown } from './read-refresh.js';
import { createScheduledPollDelay } from './scheduled-poll-delay.js';
import { deliverDailyReport } from './daily-report-delivery.js';

test('WhatsApp reconnect backs off and stays bounded; logout requires pairing', () => {
  assert.equal(reconnectDelay(0, () => 0), 3000);
  assert.equal(reconnectDelay(3, () => 0), 24000);
  assert.equal(reconnectDelay(1000, () => 1), 300000);
  assert.equal(requiresPairing(401, 401), true);
  assert.equal(requiresPairing(503, 401), false);
  assert.equal(requiresPairing(undefined, 401), false);
});

test('background read cooldown is independent and resets after success', () => {
  let time = 0;
  const cooldown = createReadRefreshCooldown(() => time);
  cooldown.failed('reminder');
  assert.equal(cooldown.allowed('reminder'), false);
  assert.equal(cooldown.allowed('ranking'), true);
  time = 60000;
  assert.equal(cooldown.allowed('reminder'), true);
  cooldown.failed('reminder');
  time += 60000;
  assert.equal(cooldown.allowed('reminder'), false);
  cooldown.succeeded('reminder');
  assert.equal(cooldown.allowed('reminder'), true);
});

test('scheduled poll delays are independent, bounded, and recover after success', () => {
  let time = 1000000;
  const events = [];
  const delay = createScheduledPollDelay({ now: () => time, transition: e => events.push(e) });
  delay.success('tickDuty');
  delay.failure('tickDuty', { code: 'API_TIMEOUT' });
  assert.equal(delay.allowed('tickDuty'), false);
  assert.equal(delay.allowed('claimNextPendingTransaction'), true);
  for (let i = 0; i < 8; i++) {
    time += 900000;
    delay.failure('tickDuty', { code: 'API_TIMEOUT' });
  }
  assert.equal(delay.snapshot()[0].nextAt - time, 900000);
  delay.success('tickDuty');
  assert.equal(delay.allowed('tickDuty'), true);
  assert.deepEqual(events.map(e => e.type), ['ERROR', 'RECOVERY']);
  delay.failure('tickDuty', { code: 'API_REJECTED' });
  assert.equal(delay.allowed('tickDuty'), true);
});

test('scheduled poll state restores the latest transition after restart', () => {
  const delay = createScheduledPollDelay({ now: () => Date.parse('2026-12-21T01:00:30Z') });
  delay.restore([{ category: 'GOOGLE_SHEETS', source: 'poll:tickDuty', type: 'ERROR',
    message: 'API_TIMEOUT', timestamp: '2026-12-21T01:00:00Z' }]);
  assert.equal(delay.allowed('tickDuty'), false);
  delay.restore([{ category: 'GOOGLE_SHEETS', source: 'poll:tickDuty', type: 'RECOVERY',
    timestamp: '2026-12-21T01:00:20Z' }]);
  assert.equal(delay.allowed('tickDuty'), true);
});

test('daily report keeps the claim on uncertain delivery or status update', async () => {
  const report = { signature: 'same', text: 'Rekap' };
  const date = '2026-12-21';
  let finishes = 0;
  await assert.rejects(deliverDailyReport({ date, report,
    send: async () => { throw new Error('unknown'); },
    finish: async () => { finishes++; } }));
  assert.equal(finishes, 0);
  await assert.rejects(deliverDailyReport({ date, report,
    send: async () => ({ key: { id: 'sent' } }),
    finish: async body => { assert.equal(body.success, true); assert.equal(body.whatsapp_message_id, 'sent');
      throw new Error('timeout'); } }));
});

test("scheduled polls back off on lock contention and recover", () => {
  let time = 0;
  const events = [];
  const delay = createScheduledPollDelay({ now: () => time, transition: event => events.push(event) });
  delay.failure("dailyReports", { code: "API_BUSY" });
  assert.equal(delay.allowed("dailyReports"), false);
  time = 60000;
  assert.equal(delay.allowed("dailyReports"), true);
  delay.success("dailyReports");
  assert.deepEqual(events.map(event => event.type), ["ERROR", "RECOVERY"]);
});

test("document permission failures use a bounded cooldown and recover", () => {
  let time = 0;
  const events = [];
  const delay = createScheduledPollDelay({ now: () => time, transition: event => events.push(event) });
  delay.failure("reminders", { code: "API_PERMISSION" });
  assert.equal(delay.allowed("reminders"), false);
  assert.equal(delay.allowed("tickDuty"), true);
  assert.equal(delay.snapshot()[0].nextAt, 900000);
  for (let i = 0; i < 5; i++) {
    time = delay.snapshot()[0].nextAt;
    delay.failure("reminders", { code: "API_PERMISSION" });
  }
  assert.equal(delay.snapshot()[0].nextAt - time, 3600000);
  delay.success("reminders");
  assert.equal(delay.allowed("reminders"), true);
  assert.deepEqual(events.map(event => event.type), ["ERROR", "RECOVERY"]);
});
