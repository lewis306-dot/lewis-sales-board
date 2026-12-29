// Applied to every upload before it is stored. The board is shown on showroom TVs, so customers
// are reduced to last names (business names kept) and anything not on the board is dropped.
const STORES = ['LFS', 'LCD', 'SFS'];
const PERSON_KEYS = ['name','store','units','new','used','blank','trades','novNew','novUsed','novTotal','callsOut','callsIn','texts','emails','videos','videosMTD','tasks','tasksPct'];

export function lastName(c) {
  if (!c) return c;
  const s = String(c).trim();
  if (/\b(inc|llc|co|corp|company|ltd)\b\.?/i.test(s) || /names not captured|more/i.test(s)) return s;
  const w = s.split(/\s+/); return w[w.length - 1];
}
const pick = (o, keys) => Object.fromEntries(keys.map(k => [k, o?.[k] ?? null]));

export function sanitize(feed) {
  const errs = [];
  if (!feed || typeof feed !== 'object') errs.push('Body is not a JSON object.');
  else {
    if (!Array.isArray(feed.people) || !feed.people.length) errs.push('"people" must be a non-empty array.');
    const p = feed.period;
    if (!p || !(p.year > 2000) || !(p.month >= 1 && p.month <= 12) || !(p.day >= 1 && p.day <= 31)) errs.push('"period" needs year, month and day.');
    if (!feed.stores || !STORES.every(s => feed.stores[s])) errs.push('"stores" needs LFS, LCD and SFS.');
    if (!feed.today) errs.push('"today" is missing.');
  }
  if (errs.length) { const e = new Error(errs.join(' ')); e.status = 400; throw e; }
  const keepStore = r => STORES.includes(r?.store);
  return {
    schema: 1,
    source: feed.source || 'json',
    asOf: feed.asOf || null,
    receivedAt: feed.receivedAt,
    period: pick(feed.period, ['year', 'month', 'day']),
    snap: pick(feed.snap || {}, ['deals', 'calls', 'videos']),
    stores: Object.fromEntries(STORES.map(s => [s, pick(feed.stores[s], ['units', 'new', 'used', 'blank', 'goal', 'goalNew', 'goalUsed'])])),
    people: feed.people.filter(keepStore).map(p => pick(p, PERSON_KEYS)),
    house: (feed.house || []).filter(keepStore).map(p => pick(p, PERSON_KEYS)),
    sold: (feed.sold || []).filter(keepStore).map(x => ({ ...pick(x, ['sp', 'store', 'vehicle', 'stock', 'type', 'trade']), customer: lastName(x.customer) })),
    appts: (feed.appts || []).filter(keepStore).map(x => ({ ...pick(x, ['store', 'sp', 'status', 'checkIn', 'checkOut', 'vehicle']), customer: lastName(x.customer) })),
    visits: (feed.visits || []).filter(keepStore).map(x => ({ ...pick(x, ['store', 'sp', 'source', 'checkIn', 'checkOut', 'status']), customer: lastName(x.customer) })),
    today: feed.today,
    crm: feed.crm ? Object.fromEntries(STORES.filter(s => feed.crm[s]).map(s => [s, pick(feed.crm[s], ['callsOut', 'callsVerified', 'textsOut', 'emailsOut', 'videosSent', 'apptsCreated'])])) : null,
    crmAppts: (feed.crmAppts || []).filter(keepStore).map(x => ({ ...pick(x, ['store', 'sp', 'status', 'checkIn', 'checkOut', 'vehicle']), customer: lastName(x.customer) })),
    street: feed.street ? { mtd: pick(feed.street.mtd || {}, STORES), today: (feed.street.today || []).filter(keepStore).map(x => ({ ...pick(x, ['store', 'sp', 'vehicle']), customer: lastName(x.customer) })) } : null,
    leads: feed.leads ? Object.fromEntries(STORES.filter(s => feed.leads[s]).map(s => [s, pick(feed.leads[s], ['today', 'mtd', 'avgDays'])])) : null,
    warnings: feed.warnings || [],
  };
}
