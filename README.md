# Moodle Payment Reconciliation Monitor (prototype)

n8n workflow that reconciles Moodle and payment-provider records by `payment_id`
and produces one report. Fictional data only; not running in production.

- `dist/moodle-payment-reconciliation.workflow.json` - import into n8n (built for 2.49.8)
- `fixtures/` - test data and expected result
- `src/reconcile_core.js` - reconciliation logic (same code as the "Reconcile by payment_id" Code node)
- `src/test.js` - unit tests: `node src/test.js`
- `src/build.js` - rebuilds the workflow JSON from sources: `node src/build.js`
- `src/simulate.js` - runs the built workflow outside n8n: `node src/simulate.js`

## Workflow Overview

![Workflow Architecture](docs/screenshots/workflow-overview.png)

## Execution Results

![Reconciliation Results](docs/screenshots/execution-results.png)

## Completed Report

![Completed Report](docs/screenshots/completed-report.png)
