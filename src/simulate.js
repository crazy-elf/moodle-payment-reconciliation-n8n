// Mini-runner: executes the built workflow JSON outside n8n to check Code nodes,
// Set-node expressions, error outputs and connections. Not a replacement for running in n8n.
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const wf = JSON.parse(fs.readFileSync(path.join(__dirname, '../dist/moodle-payment-reconciliation.workflow.json')));
const byName = Object.fromEntries(wf.nodes.map(n => [n.name, n]));

function evalExpr(v, ctx) {
  if (typeof v !== 'string' || !v.startsWith('=')) return v;
  const body = v.slice(1).replace(/\{\{([\s\S]*?)\}\}/g, (_, e) => '${' + e + '}');
  const single = v.slice(1).trim().match(/^\{\{([\s\S]*)\}\}$/);
  const f = new Function('$json', '$prevNode', single ? `return (${single[1]});` : 'return `' + body + '`;');
  return f(ctx.$json, ctx.$prevNode);
}

function run(overrides = {}, mutate) {
  const out = {};          // node name -> output items (main 0)
  const log = [];
  const $ = name => ({ first: () => out[name][0], all: () => out[name] });
  const queue = [{ name: 'Run manually', input: [{ json: {} }], prev: null }];
  let failed = null;
  while (queue.length) {
    const { name, input, prev } = queue.shift();
    const node = byName[name];
    let outputs;
    try {
      switch (node.type) {
        case 'n8n-nodes-base.manualTrigger': outputs = [[{ json: {} }]]; break;
        case 'n8n-nodes-base.set': {
          outputs = [input.map(item => {
            const json = {};
            for (const as of node.parameters.assignments.assignments) {
              json[as.name] = evalExpr(as.value, { $json: item.json, $prevNode: { name: prev } });
            }
            if (name === 'Settings') Object.assign(json, overrides);
            return { json };
          })];
          break;
        }
        case 'n8n-nodes-base.code': {
          let code = node.parameters.jsCode;
          if (mutate) code = mutate(name, code);
          const res = new Function('$', '$input', code)($, { all: () => input, first: () => input[0] });
          outputs = [res];
          break;
        }
        case 'n8n-nodes-base.splitOut':
          outputs = [input.flatMap(i => i.json[node.parameters.fieldToSplitOut].map(x => ({ json: x })))]; break;
        case 'n8n-nodes-base.stopAndError':
          throw Object.assign(new Error(evalExpr(node.parameters.errorMessage, { $json: input[0].json })), { stop: true });
      }
    } catch (e) {
      if (node.onError === 'continueErrorOutput' && !e.stop) {
        outputs = [[], input.map(i => ({ json: { ...i.json, error: e.message } }))];
      } else { failed = { node: name, message: e.message }; break; }
    }
    out[name] = outputs[0];
    log.push(name + (outputs[1] ? ' -> ERROR OUTPUT' : ''));
    (wf.connections[name]?.main || []).forEach((targets, idx) => {
      const items = outputs[idx] || [];
      if (items.length) for (const t of targets) queue.push({ name: t.node, input: items, prev: name });
    });
  }
  return { out, log, failed };
}

const r = run();
const rep = r.out['Report: check completed'][0].json;
assert.strictEqual(r.failed, null);
assert.strictEqual(rep.checked_count, 5);
assert.strictEqual(rep.attention_count, 3);
assert.strictEqual(r.out['Attention rows'].length, 3);
console.log('NORMAL RUN path:', r.log.join(' > '));
console.log(rep.report_text, '\n');

const r2 = run();
assert.deepStrictEqual(r2.out['Report: check completed'], r.out['Report: check completed']);
console.log('RE-RUN: identical report, Attention rows =', r2.out['Attention rows'].length, '\n');

for (const src of ['moodle', 'provider']) {
  const x = run({ simulate_outage: src });
  const inc = x.out['Report: check NOT completed'][0].json;
  assert.strictEqual(inc.check_status, 'incomplete');
  assert.ok(!x.out['Report: check completed']);
  assert.ok(x.failed && x.failed.node === 'Mark run as failed');
  console.log(`OUTAGE ${src}: path:`, x.log.join(' > '));
  console.log(inc.report_text);
  console.log('Execution error:', x.failed.message, '\n');
}

const b = run({}, (name, code) => name === 'Fetch Moodle payments (mock)'
  ? code.replace("records.length, records }", "records.length, records: {} }") : code);
const binc = b.out['Report: check NOT completed'][0].json;
assert.strictEqual(binc.failed_step, 'Reconcile by payment_id');
console.log('BROKEN DATA:', binc.report_text.split('\n').slice(2, 4).join(' | '));
console.log('\nAll simulation checks passed');
