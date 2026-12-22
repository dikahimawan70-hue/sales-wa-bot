import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiHealthTracker } from './api-health.js';

test('only success of the same operation clears its failure, including after restore', () => {
  const events = [];
  const tracker = createApiHealthTracker(event => events.push(event));
  tracker.observe({ action: 'getPeriod', ok: true }, '2026-12-21T01:00:00Z');
  tracker.observe({ action: 'getPeriod', ok: false, code: 'API_TIMEOUT' }, '2026-12-21T02:00:00Z');
  tracker.observe({ action: 'getTeamSummary', ok: true }, '2026-12-21T03:00:00Z');
  assert.equal(tracker.snapshot()[0].failure, 'API_TIMEOUT');
  const restored = createApiHealthTracker();
  restored.restore([{ category: 'GOOGLE_SHEETS', source: 'api:getPeriod', type: 'ERROR',
    message: 'API_TIMEOUT lastSuccessAt=2026-12-21T01:00:00Z', timestamp: '2026-12-21T02:00:00Z' }]);
  restored.observe({ action: 'getPeriod', ok: true }, '2026-12-21T04:00:00Z');
  assert.equal(restored.snapshot()[0].failure, undefined);
  assert.equal(restored.snapshot()[0].recoveredAt, '2026-12-21T04:00:00Z');
  assert.equal(events.length, 1);
});
