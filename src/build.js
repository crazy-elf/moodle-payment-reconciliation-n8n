// Builds the importable n8n workflow from the tested sources.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.join(__dirname, '..');
const core = fs.readFileSync(path.join(__dirname, 'reconcile_core.js'), 'utf8');
const moodle = JSON.parse(fs.readFileSync(path.join(root, 'fixtures/moodle_payments.json')));
const provider = JSON.parse(fs.readFileSync(path.join(root, 'fixtures/provider_payments.json')));
const id = () => crypto.randomUUID();

const N = {
  trigger: 'Run manually',
  settings: 'Settings',
  moodle: 'Fetch Moodle payments (mock)',
  provider: 'Fetch provider payments (mock)',
  reconcile: 'Reconcile by payment_id',
  report: 'Report: check completed',
  rows: 'Attention rows',
  incomplete: 'Report: check NOT completed',
  fail: 'Mark run as failed',
};

const mockCode = (source, label, records) => `// MOCK SOURCE - fictional test data only. No real endpoints, tokens or client data.
// In a real version replace this node with HTTP Request or a read-only MySQL query
// that returns the same shape: { records: [ { payment_id, status, amount, currency, created_at } ] }.
const settings = $('${N.settings}').first().json;
if (settings.simulate_outage === '${source}') {
  throw new Error('${label} source unavailable (simulated outage): no data received');
}

const records = ${JSON.stringify(records, null, 2)};

return [{ json: { source: '${source}', record_count: records.length, records } }];
`;

const reconcileCode = `${core}
// ---- n8n wrapper ----
const settings = $('${N.settings}').first().json;
const moodleRecords = $('${N.moodle}').first().json.records;
const providerRecords = $('${N.provider}').first().json.records;
return [{ json: reconcile(moodleRecords, providerRecords, settings) }];
`;

const errExpr = `(typeof $json.error === 'object' && $json.error !== null ? ($json.error.message || JSON.stringify($json.error)) : ($json.error || 'unknown error'))`;

const reportText = `={{ 'PAYMENT RECONCILIATION - CHECK COMPLETED\\nAs of: ' + $json.as_of + ' | pending threshold: ' + $json.pending_threshold_minutes + ' min\\nChecked: ' + $json.checked_count + ' payments | need attention: ' + $json.attention_count + ' | OK: ' + $json.ok_count + ' | fresh pending (not a problem yet): ' + $json.pending_fresh_count + '\\n\\n' + ($json.attention_count === 0 ? 'No discrepancies found.' : 'Needs attention:\\n' + $json.attention.map(p => '- ' + p.payment_id + ' | Moodle: ' + p.moodle_status + ' | provider: ' + p.provider_status + ' | age: ' + p.age + ' | ' + p.reason).join('\\n')) }}`;

const incompleteText = `={{ 'PAYMENT RECONCILIATION - CHECK NOT COMPLETED\\nThis is NOT \"no problems found\": payments were not fully compared.\\nFailed step: ' + $prevNode.name + '\\nError: ' + ${errExpr} + '\\nNext: open Executions to see the error, fix the cause, then run again.' }}`;

const a = (name, value, type) => ({ id: id(), name, value, type });

const nodes = [
  {
    parameters: {
      content: '## Moodle Payment Reconciliation Monitor (prototype)\nFictional JSON data only. Nothing is written to Moodle, no emails are sent.\n\n**Tests:** change only the **Settings** node.\n- `pending_threshold_minutes` - stale pending threshold\n- `as_of` - fixed "now" for repeatable tests (empty = current time)\n- `simulate_outage` - none / moodle / provider',
      height: 260, width: 520,
    },
    id: id(), name: 'About this workflow', type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position: [-60, -320],
  },
  { parameters: {}, id: id(), name: N.trigger, type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 0] },
  {
    parameters: {
      mode: 'manual',
      assignments: { assignments: [
        a('pending_threshold_minutes', 60, 'number'),
        a('as_of', '2026-11-29T10:00:00Z', 'string'),
        a('simulate_outage', 'none', 'string'),
      ] },
      options: {},
    },
    id: id(), name: N.settings, type: 'n8n-nodes-base.set', typeVersion: 3.4, position: [220, 0],
  },
  { parameters: { jsCode: mockCode('moodle', 'Moodle', moodle) }, id: id(), name: N.moodle, type: 'n8n-nodes-base.code', typeVersion: 2, position: [440, 0], onError: 'continueErrorOutput' },
  { parameters: { jsCode: mockCode('provider', 'Payment provider', provider) }, id: id(), name: N.provider, type: 'n8n-nodes-base.code', typeVersion: 2, position: [680, -20], onError: 'continueErrorOutput' },
  { parameters: { jsCode: reconcileCode }, id: id(), name: N.reconcile, type: 'n8n-nodes-base.code', typeVersion: 2, position: [920, -40], onError: 'continueErrorOutput' },
  {
    parameters: {
      mode: 'manual',
      assignments: { assignments: [
        a('check_status', '={{ $json.check_status }}', 'string'),
        a('as_of', '={{ $json.as_of }}', 'string'),
        a('checked_count', '={{ $json.checked_count }}', 'number'),
        a('attention_count', '={{ $json.attention_count }}', 'number'),
        a('report_text', reportText, 'string'),
        a('attention', '={{ $json.attention }}', 'array'),
        a('payments', '={{ $json.payments }}', 'array'),
      ] },
      options: {},
    },
    id: id(), name: N.report, type: 'n8n-nodes-base.set', typeVersion: 3.4, position: [1160, -60],
  },
  { parameters: { fieldToSplitOut: 'attention', options: {} }, id: id(), name: N.rows, type: 'n8n-nodes-base.splitOut', typeVersion: 1, position: [1380, -60] },
  {
    parameters: {
      mode: 'manual',
      assignments: { assignments: [
        a('check_status', 'incomplete', 'string'),
        a('failed_step', '={{ $prevNode.name }}', 'string'),
        a('error_message', `={{ ${errExpr} }}`, 'string'),
        a('report_text', incompleteText, 'string'),
      ] },
      options: {},
    },
    id: id(), name: N.incomplete, type: 'n8n-nodes-base.set', typeVersion: 3.4, position: [1160, 260],
  },
  {
    parameters: { errorMessage: '={{ "Reconciliation NOT completed. Failed step: " + $json.failed_step + ". Error: " + $json.error_message }}' },
    id: id(), name: N.fail, type: 'n8n-nodes-base.stopAndError', typeVersion: 1, position: [1380, 260],
  },
];

const to = (node) => [{ node, type: 'main', index: 0 }];
const connections = {
  [N.trigger]: { main: [to(N.settings)] },
  [N.settings]: { main: [to(N.moodle)] },
  [N.moodle]: { main: [to(N.provider), to(N.incomplete)] },
  [N.provider]: { main: [to(N.reconcile), to(N.incomplete)] },
  [N.reconcile]: { main: [to(N.report), to(N.incomplete)] },
  [N.report]: { main: [to(N.rows)] },
  [N.incomplete]: { main: [to(N.fail)] },
};

const workflow = {
  name: 'Moodle Payment Reconciliation Monitor (prototype)',
  nodes,
  connections,
  pinData: {},
  settings: { executionOrder: 'v1', saveManualExecutions: true, saveDataErrorExecution: 'all' },
  meta: { templateCredsSetupCompleted: true },
};

fs.writeFileSync(path.join(root, 'dist/moodle-payment-reconciliation.workflow.json'), JSON.stringify(workflow, null, 2));
module.exports = { N };
console.log('built dist/moodle-payment-reconciliation.workflow.json,', nodes.length, 'nodes');
