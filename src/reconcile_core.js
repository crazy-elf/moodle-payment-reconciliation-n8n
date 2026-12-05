// ---- Reconciliation logic (pure function, no n8n dependencies) ----
// Same code is pasted into the n8n Code node "Reconcile by payment_id".

const STATUS_MAP = {
  paid: 'paid', succeeded: 'paid', success: 'paid', completed: 'paid', captured: 'paid',
  pending: 'pending', processing: 'pending', created: 'pending', requires_action: 'pending',
  failed: 'failed', canceled: 'failed', cancelled: 'failed', declined: 'failed', expired: 'failed',
};

function normStatus(raw) {
  if (raw === undefined || raw === null || raw === '') return 'not_found';
  return STATUS_MAP[String(raw).toLowerCase().trim()] || 'unknown';
}

function formatAge(min) {
  if (min === null) return 'n/a';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function groupById(records, sourceName) {
  if (!Array.isArray(records)) {
    throw new Error(`${sourceName}: data is not a list of payments. Check NOT completed.`);
  }
  const groups = new Map();
  const invalid = [];
  for (const r of records) {
    const id = r && typeof r.payment_id === 'string' ? r.payment_id.trim() : '';
    if (!id) { invalid.push(r); continue; }
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(r);
  }
  return { groups, invalid };
}

// Describes a group of records with the same payment_id inside ONE source.
function describeGroup(list, sourceLabel) {
  if (!list || list.length === 0) return { rec: null, status: 'not_found', dupReason: null };
  const rec = list[0];
  if (list.length === 1) return { rec, status: normStatus(rec.status), dupReason: null };
  const statuses = [...new Set(list.map(r => normStatus(r.status)))];
  const identical = list.every(r => JSON.stringify(r) === JSON.stringify(rec));
  if (statuses.length > 1) {
    return {
      rec,
      status: 'conflict(' + statuses.join('|') + ')',
      dupReason: { code: 'CONFLICTING_DUPLICATE', text: `${list.length} records in ${sourceLabel} with different statuses` },
    };
  }
  return {
    rec,
    status: statuses[0],
    dupReason: {
      code: 'DUPLICATE_RECORD',
      text: `${list.length} ${identical ? 'identical' : 'non-identical'} records in ${sourceLabel}`,
    },
  };
}

function reconcile(moodleRecords, providerRecords, settings) {
  const threshold = Number(settings.pending_threshold_minutes);
  if (!Number.isFinite(threshold) || threshold <= 0) {
    throw new Error('Settings: pending_threshold_minutes must be a positive number. Check NOT completed.');
  }
  const asOf = settings.as_of ? new Date(settings.as_of) : new Date();
  if (isNaN(asOf.getTime())) throw new Error('Settings: as_of is not a valid ISO date. Check NOT completed.');

  const m = groupById(moodleRecords, 'Moodle');
  const p = groupById(providerRecords, 'Provider');
  const ids = [...new Set([...m.groups.keys(), ...p.groups.keys()])].sort();

  const payments = ids.map(id => {
    const mg = describeGroup(m.groups.get(id), 'Moodle');
    const pg = describeGroup(p.groups.get(id), 'Provider');
    const reasons = [];
    if (mg.dupReason) reasons.push(mg.dupReason);
    if (pg.dupReason) reasons.push(pg.dupReason);

    const times = [mg.rec, pg.rec]
      .filter(r => r && r.created_at)
      .map(r => new Date(r.created_at).getTime())
      .filter(t => !isNaN(t));
    const ageMin = times.length ? Math.max(0, Math.floor((asOf.getTime() - Math.min(...times)) / 60000)) : null;

    const ms = mg.status, ps = pg.status;
    const conflict = ms.startsWith('conflict') || ps.startsWith('conflict');
    let category = 'OK';

    if (!conflict) {
      if (ms === 'unknown' || ps === 'unknown') {
        reasons.push({ code: 'UNKNOWN_STATUS', text: `Unrecognized status (Moodle: ${mg.rec && mg.rec.status}, provider: ${pg.rec && pg.rec.status})` });
      } else if (ps === 'paid' && ms !== 'paid') {
        reasons.push({ code: 'PAID_NOT_IN_MOODLE', text: ms === 'not_found'
          ? 'Provider confirmed payment, no record in Moodle'
          : `Provider confirmed payment, Moodle status is "${ms}"` });
      } else if (ms === 'paid' && ps !== 'paid') {
        reasons.push({ code: 'MOODLE_PAID_NOT_CONFIRMED', text: `Moodle shows paid, provider status is "${ps}"` });
      } else if (ms === 'pending' || ps === 'pending') {
        if (ageMin !== null && ageMin >= threshold) {
          reasons.push({ code: 'PENDING_STALE', text: `Pending for ${formatAge(ageMin)} (threshold ${threshold}m)` });
        } else {
          category = 'PENDING_FRESH';
        }
      } else if (ms === 'paid' && ps === 'paid') {
        const a = mg.rec, b = pg.rec;
        if (Number(a.amount) !== Number(b.amount) || String(a.currency) !== String(b.currency)) {
          reasons.push({ code: 'AMOUNT_MISMATCH', text: `Moodle ${a.amount} ${a.currency} vs provider ${b.amount} ${b.currency}` });
        }
      } else if (ms !== ps) {
        reasons.push({ code: 'STATUS_MISMATCH', text: `Moodle "${ms}" vs provider "${ps}"` });
      }
    }

    if (reasons.length) category = reasons.map(r => r.code).join('+');
    return {
      payment_id: id,
      moodle_status: ms,
      provider_status: ps,
      age_minutes: ageMin,
      age: formatAge(ageMin),
      category,
      needs_attention: reasons.length > 0,
      reason: reasons.map(r => r.text).join('; '),
    };
  });

  const attention = payments.filter(x => x.needs_attention);
  return {
    check_status: 'completed',
    as_of: asOf.toISOString(),
    pending_threshold_minutes: threshold,
    checked_count: payments.length,
    attention_count: attention.length,
    ok_count: payments.filter(x => x.category === 'OK').length,
    pending_fresh_count: payments.filter(x => x.category === 'PENDING_FRESH').length,
    invalid_records: { moodle: m.invalid.length, provider: p.invalid.length },
    attention,
    payments,
  };
}
