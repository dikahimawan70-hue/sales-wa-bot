import test from 'node:test';
import assert from 'node:assert/strict';
import { sendDepositConfirmation } from './deposit-confirmation.js';

const saved = { sales_name: 'Sales', amount: 100, message_id: 'in', outbound_message_id: 'out' };

test('confirmation uses the claimed ID and finishes only after sending', async () => {
  const events = [];
  const result = await sendDepositConfirmation({ saved, formatAmount: String,
    send: async (message, options) => events.push(['send', message, options]),
    callApi: async (...args) => events.push(['api', ...args]), log: () => assert.fail('unexpected log') });
  assert.equal(result, true);
  assert.equal(events[0][2].messageId, 'out');
  assert.deepEqual(events[1], ['api', 'finishTransactionConfirmation', {
    message_id: 'in', outbound_message_id: 'out', success: true, whatsapp_message_id: 'out'
  }]);
});

test('uncertain send leaves claim intact for recovery', async () => {
  const logs = [];
  const result = await sendDepositConfirmation({ saved, formatAmount: String,
    send: async () => { throw new Error('transport'); },
    callApi: async () => assert.fail('claim must remain intact'), log: value => logs.push(value) });
  assert.equal(result, false);
  assert.equal(logs.length, 1);
});

test('uncertain finish does not resend or release the claim', async () => {
  let sends = 0;
  const actions = [];
  const result = await sendDepositConfirmation({ saved, formatAmount: String,
    send: async () => { sends++; }, callApi: async action => { actions.push(action); throw new Error('timeout'); },
    log: () => {} });
  assert.equal(result, true);
  assert.equal(sends, 1);
  assert.deepEqual(actions, ['finishTransactionConfirmation']);
});
