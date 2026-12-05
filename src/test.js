const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const root = path.join(__dirname, '..');
const ctx = {};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, 'reconcile_core.js'), 'utf8') + '\nthis.reconcile = reconcile;', ctx);
const reconcile = ctx.reconcile;

const moodle = JSON.parse(fs.readFileSync(path.join(root, 'fixtures/moodle_payments.json')));
const provider = JSON.parse(fs.readFileSync(path.join(root, 'fixtures/provider_payments.json')));
const expected = JSON.parse(fs.readFileSync(path.join(root, 'fixtures/expected_report.json')));
const S = { pending_threshold_minutes: 60, as_of: '2026-11-29T10:00:00Z' };
const plain = o => JSON.parse(JSON.stringify(o));

let n = 0;
function t(name, fn) { fn(); n++; console.log('PASS', name); }

const r1 = plain(reconcile(moodle, provider, S));

t('T1-T5 main dataset matches expected_report.json', () => {
  for (const k of ['check_status', 'checked_count', 'attention_count', 'ok_count', 'pending_fresh_count']) {
    assert.strictEqual(r1[k], expected[k], k);
  }
  const got = r1.attention.map(({ payment_id, moodle_status, provider_status, age_minutes, category }) =>
    ({ payment_id, moodle_status, provider_status, age_minutes, category }));
  assert.deepStrictEqual(got, expected.attention);
  for (const e of expected.not_in_attention) {
    const row = r1.payments.find(p => p.payment_id === e.payment_id);
    assert.strictEqual(row.category, e.category);
    assert.strictEqual(row.needs_attention, false);
  }
});

t('one row per payment_id (duplicate collapsed)', () => {
  const ids = r1.payments.map(p => p.payment_id);
  assert.strictEqual(new Set(ids).size, ids.length);
  assert.strictEqual(ids.filter(i => i === 'PAY-1005').length, 1);
});

t('T6 re-run on same data gives identical report, no accumulation', () => {
  const r2 = plain(reconcile(moodle, provider, S));
  assert.deepStrictEqual(r2, r1);
});

t('T7 threshold is one setting: 100 min makes PAY-1003 fresh', () => {
  const r = plain(reconcile(moodle, provider, { ...S, pending_threshold_minutes: 100 }));
  assert.strictEqual(r.payments.find(p => p.payment_id === 'PAY-1003').category, 'PENDING_FRESH');
  assert.strictEqual(r.attention_count, 2);
});

t('boundary: age exactly = threshold counts as stale', () => {
  const r = plain(reconcile(moodle, provider, { ...S, pending_threshold_minutes: 90 }));
  assert.strictEqual(r.payments.find(p => p.payment_id === 'PAY-1003').category, 'PENDING_STALE');
});

t('conflicting duplicate is flagged, still one row', () => {
  const m2 = plain(moodle); m2[4].status = 'pending';
  const r = plain(reconcile(m2, provider, S));
  const row = r.payments.filter(p => p.payment_id === 'PAY-1005');
  assert.strictEqual(row.length, 1);
  assert.strictEqual(row[0].category, 'CONFLICTING_DUPLICATE');
});

t('T9 broken source data or settings throw (-> "check NOT completed")', () => {
  assert.throws(() => reconcile({ error: 'timeout' }, provider, S), /NOT completed/);
  assert.throws(() => reconcile(moodle, provider, { ...S, pending_threshold_minutes: 'abc' }), /NOT completed/);
});

console.log(`\n${n} tests passed\n`);
console.log(JSON.stringify(r1, null, 2));
