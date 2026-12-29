// Turns the Sales Score Board workbook (the Tekion MTD prototype layout) into the board's JSON feed.
// Used by the ingest function on Netlify and by scripts/parse-local.mjs for testing.
import ExcelJS from 'exceljs';

const STORES = ['LFS', 'LCD', 'SFS'];
const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];

// ExcelJS cell values can be rich text, formulas, hyperlinks or dates; flatten to plain values.
function plain(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if ('result' in v) return plain(v.result);
    if (Array.isArray(v.richText)) return v.richText.map(t => t.text).join('');
    if ('text' in v) return v.text;
    if ('error' in v) return null;
  }
  return v;
}
function rowsOf(ws) {
  const out = [];
  ws.eachRow({ includeEmpty: true }, (row, n) => {
    const vals = [];
    for (let c = 1; c <= ws.columnCount; c++) vals.push(plain(row.getCell(c).value));
    out[n - 1] = vals;
  });
  for (let i = 0; i < out.length; i++) if (!out[i]) out[i] = [];
  return out;
}
const num = v => (v === null || v === undefined || v === '' ? null : (isNaN(Number(v)) ? null : Number(v)));
const str = v => (v === null || v === undefined ? null : String(v).trim());
const key = h => String(h ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
function timeStr(v) {
  if (v instanceof Date) { // Excel time stored as a date
    let h = v.getUTCHours(), m = v.getUTCMinutes(); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
    return `${h}:${String(m).padStart(2, '0')} ${ap}`;
  }
  return str(v);
}
// "5:10 p.m." -> "5:10 PM"
const tidyTime = (h, m, ap) => `${+h}:${m} ${ap.toUpperCase()}M`;

// Offset for America/Chicago on a given date, e.g. "-06:00"
function chicagoOffset(y, mo, d) {
  const s = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', timeZoneName: 'shortOffset' })
    .formatToParts(new Date(Date.UTC(y, mo - 1, d, 18))).find(p => p.type === 'timeZoneName').value; // "GMT-6"
  const m = s.match(/GMT([+-])(\d+)(?::(\d+))?/);
  return m ? `${m[1]}${m[2].padStart(2, '0')}:${(m[3] || '00').padStart(2, '0')}` : '-06:00';
}

export async function parseWorkbook(buffer, { receivedAt = new Date().toISOString() } = {}) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const warnings = [];
  const sheet = name => wb.worksheets.find(w => w.name.toLowerCase().startsWith(name));

  /* ---------- Sales Board sheet: standings ---------- */
  const board = sheet('sales board') || wb.worksheets[0];
  const R = rowsOf(board);
  const title = R.map(r => r.filter(Boolean).join(' ')).slice(0, 3).join(' ');
  const hIdx = R.findIndex(r => key(r[1]) === 'salesperson');
  if (hIdx < 0) throw new Error('Could not find the "Salesperson" header row on the Sales Board sheet.');
  const H = {}; R[hIdx].forEach((h, i) => { if (h) H[key(h)] = i; });
  const col = (...names) => { for (const n of names) if (H[n] !== undefined) return H[n]; return undefined; };
  const C = {
    units: col('units'), new: col('new'), used: col('used'), blank: col('blank stock'), trades: col('trades'),
    novNew: col('nov new'), novUsed: col('nov used'), novTotal: col('nov total'),
    callsOut: col('calls out today'), callsIn: col('calls in today'), texts: col('texts today'), emails: col('emails today'),
    videos: col('videos sent today'), videosMTD: col('videos sent mtd'), tasks: col('tasks done today'), tasksPct: col('tasks % mtd'),
  };
  // Prior-month columns are named after the month ("Nov New"); pick up whatever month is there.
  for (const [h, i] of Object.entries(H)) {
    const m = h.match(/^(\w{3}) (new|used|total)$/);
    if (m && !['blank'].includes(m[1])) C['nov' + m[2][0].toUpperCase() + m[2].slice(1)] = i;
  }
  for (const k of ['units', 'new', 'used']) if (C[k] === undefined) throw new Error(`Missing "${k}" column on the Sales Board sheet.`);
  ['videos', 'videosMTD', 'callsIn', 'tasksPct'].forEach(k => { if (C[k] === undefined) warnings.push(`Column for ${k} not found; shown as blank.`); });

  const people = [], house = [];
  let mode = 'rank';
  for (let i = hIdx + 1; i < R.length; i++) {
    const r = R[i]; const a = str(r[0]) || '', name = str(r[1]);
    if (/^house/i.test(a)) { mode = 'house'; continue; }
    if (!name || /^total/i.test(name)) continue;
    const store = str(r[2]);
    if (!STORES.includes(store)) continue;
    const g = k => (C[k] === undefined ? null : num(r[C[k]]));
    const d = { name, store, units: g('units') ?? 0, new: g('new') ?? 0, used: g('used') ?? 0, blank: g('blank') ?? 0, trades: g('trades'),
      novNew: g('novNew'), novUsed: g('novUsed'), novTotal: g('novTotal'), callsOut: g('callsOut'), callsIn: g('callsIn'),
      texts: g('texts'), emails: g('emails'), videos: g('videos'), videosMTD: g('videosMTD'), tasks: g('tasks'), tasksPct: g('tasksPct') };
    (mode === 'rank' ? people : house).push(d);
  }

  // Period and snapshot times from the title lines
  const pm = title.match(/(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d+\s*[–-]\s*(\d+),\s*(\d{4})/i);
  let period;
  if (pm) period = { year: +pm[3], month: MONTHS.indexOf(pm[1].toLowerCase()) + 1, day: +pm[2] };
  else {
    const t = new Date(receivedAt); period = { year: t.getFullYear(), month: t.getMonth() + 1, day: t.getDate() };
    warnings.push('Could not read the date range from the title; used the upload date.');
  }
  const snap = {};
  const sd = title.match(/snapshot[^~\d]*?\d+\s*~?\s*(\d{1,2}):(\d{2})\s*([ap])\.?\s*m/i);
  if (sd) snap.deals = tidyTime(sd[1], sd[2], sd[3]); else warnings.push('Snapshot time not found in the title.');
  const sc = title.match(/(\d{1,2}):(\d{2})\s*([ap])\.?\s*m\.?\s*calls/i);
  if (sc) snap.calls = tidyTime(sc[1], sc[2], sc[3]);

  /* ---------- Store Goal + Today sheet ---------- */
  const today = { appts: null, visits: null, calls: null, texts: null, emails: null, tasks: null, videos: null };
  const stores = {}; const sold = [], appts = [], visits = [];
  const sg = sheet('store goal');
  if (!sg) warnings.push('Store Goal + Today sheet not found; store totals come from the standings.');
  const G = sg ? rowsOf(sg) : [];
  for (const r of G) {
    const m = str(r[0])?.match(/\((LFS|LCD|SFS)\)/);
    if (m && num(r[1]) !== null) stores[m[1]] = { units: num(r[1]), new: num(r[2]) ?? 0, used: num(r[3]) ?? 0, blank: num(r[4]) ?? 0, goal: num(r[5]), goalNew: num(r[6]), goalUsed: num(r[7]) };
  }
  for (const s of STORES) if (!stores[s]) {
    const all = [...people, ...house].filter(p => p.store === s);
    stores[s] = { units: sum(all, 'units'), new: sum(all, 'new'), used: sum(all, 'used'), blank: sum(all, 'blank') };
    if (sg) warnings.push(`Store total for ${s} not found; summed from standings.`);
  }
  // Sold today table
  const dIdx = G.findIndex(r => key(r[0]) === 'deal #');
  if (dIdx >= 0) for (let i = dIdx + 1; i < G.length && G[i][0] !== null && /^\d+$/.test(String(G[i][0])); i++) {
    const r = G[i];
    sold.push({ deal: str(r[0]), sp: str(r[1]), store: str(r[2]), vehicle: str(r[3]) || '', customer: str(r[4]), stock: str(r[5]), type: str(r[6]), trade: str(r[7]) });
  }
  // Appointment and visit tables both start with a "Store | Customer" header.
  // Store cells may be plain codes ("LFS") or full names ("Lewis Ford (LFS)"); normalize to the code.
  const storeCode = v => { const s = str(v) || ''; if (STORES.includes(s)) return s; const m = s.match(/\((LFS|LCD|SFS)\)/); return m ? m[1] : null; };
  const tbl = G.map((r, i) => (key(r[0]) === 'store' && key(r[1]) === 'customer' ? i : -1)).filter(i => i >= 0);
  const readTable = (start, mapper) => { const out = []; for (let i = start + 1; i < G.length && storeCode(G[i][0]); i++) out.push(mapper(G[i], storeCode(G[i][0]))); return out; };
  if (tbl[0] !== undefined) appts.push(...readTable(tbl[0], (r, sc) => ({ store: sc, customer: str(r[1]), sp: str(r[2]), status: str(r[3]), checkIn: timeStr(r[4]), checkOut: timeStr(r[5]), vehicle: str(r[6]) })));
  if (tbl[1] !== undefined) visits.push(...readTable(tbl[1], (r, sc) => ({ store: sc, customer: str(r[1]), sp: str(r[2]), source: str(r[3]) || '', checkIn: timeStr(r[4]), checkOut: timeStr(r[5]), status: str(r[6]) })));
  // Third "Store | Customer" table (when present): today's CRM-dashboard appointments, with real times.
  const crmAppts = [];
  if (tbl[2] !== undefined) crmAppts.push(...readTable(tbl[2], (r, sc) => ({ store: sc, customer: str(r[1]), sp: str(r[2]), status: str(r[3]), checkIn: timeStr(r[4]), checkOut: timeStr(r[5]), vehicle: [str(r[7]), str(r[6])].filter(Boolean).join(' · ') })));

  // Summary lines (free text written with each pull)
  const lines = [...G, ...(sheet('how to') ? rowsOf(sheet('how to')) : [])].map(r => str(r[0]) || '').filter(Boolean);
  const line = re => lines.find(l => re.test(l)) || '';

  const aL = line(/^APPOINTMENTS TODAY/i);
  const am = aL.match(/scheduled\s+(\d+).*?shown[^\d]*(\d+).*?show rate\s+([\d.]+)%/i);
  const byStoreA = {};
  const asm = aL.match(/LFS\s+(\d+)\s*sched\/(\d+)\s*shown,\s*LCD\s+(\d+)\/(\d+),\s*SFS\s+(\d+)\/(\d+)/i);
  if (asm) { byStoreA.LFS = [+asm[1], +asm[2]]; byStoreA.LCD = [+asm[3], +asm[4]]; byStoreA.SFS = [+asm[5], +asm[6]]; }
  else STORES.forEach(s => { const l = appts.filter(a => a.store === s); byStoreA[s] = [l.length, l.filter(a => /complete|show/i.test(a.status || '')).length]; });
  const amtd = aL.match(/MTD:\s*(\d+)\s*sched,\s*(\d+)\s*shown,\s*([\d.]+)%/i);
  const shownList = appts.filter(a => /complete|show/i.test(a.status || '')).length;
  today.appts = {
    sched: am ? +am[1] : appts.length, shown: am ? +am[2] : shownList,
    rate: am ? +am[3] : (appts.length ? Math.round(shownList / appts.length * 1000) / 10 : 0),
    mtdSched: amtd ? +amtd[1] : null, mtdShown: amtd ? +amtd[2] : null, mtdRate: amtd ? +amtd[3] : null, byStore: byStoreA,
  };
  if (!am) warnings.push('Appointment summary line not found; counted from the appointment list.');

  const vL = line(/^SHOWROOM TRAFFIC/i);
  const vm = vL.match(/(\d+)\s+visits\s*\(Initial\s+(\d+)\s*\/\s*BeBack\s+(\d+)\),\s*(\d+)\s+sold/i);
  const vsm = vL.match(/LFS\s+(\d+),\s*LCD\s+(\d+),\s*SFS\s+(\d+)/i);
  const vmtd = vL.match(/MTD:\s*(\d+)\s+visits,\s*(\d+)\s+sold/i);
  const countVisits = l => l.reduce((a, v) => a + (/(\d+) more/i.test(v.customer || '') ? +v.customer.match(/(\d+) more/i)[1] : 1), 0);
  today.visits = {
    total: vm ? +vm[1] : countVisits(visits), initial: vm ? +vm[2] : null, beback: vm ? +vm[3] : null,
    sold: vm ? +vm[4] : visits.filter(v => /sold/i.test(v.status || '')).length,
    byStore: vsm ? { LFS: +vsm[1], LCD: +vsm[2], SFS: +vsm[3] } : Object.fromEntries(STORES.map(s => [s, countVisits(visits.filter(v => v.store === s))])),
    mtd: vmtd ? +vmtd[1] : null, mtdSold: vmtd ? +vmtd[2] : null,
  };
  if (!vm) warnings.push('Showroom summary line not found; counted from the visit list.');

  const cL = line(/^CALLS TODAY/i);
  const ci = cL.match(/Calls In\s+(\d+)\s*\(LFS\s+(\d+)\s*\/\s*LCD\s+(\d+)\s*\/\s*SFS\s+(\d+)\)/i);
  const co = cL.match(/Calls Out\s+(\d+)\s*\(LFS\s+(\d+)\s*\/\s*LCD\s+(\d+)\s*\/\s*SFS\s+(\d+)\)/i);
  const byS = (k) => Object.fromEntries(STORES.map(s => [s, sum(people.filter(p => p.store === s), k)]));
  today.calls = {
    inTotal: ci ? +ci[1] : sum(people, 'callsIn'), inBy: ci ? { LFS: +ci[2], LCD: +ci[3], SFS: +ci[4] } : byS('callsIn'),
    outTotal: co ? +co[1] : sum(people, 'callsOut'), outBy: co ? { LFS: +co[2], LCD: +co[3], SFS: +co[4] } : byS('callsOut'),
  };
  if (!ci || !co) warnings.push('Calls summary line not found; summed from salesperson rows.');
  const cst = cL.match(/~?\s*(\d{1,2}):(\d{2})\s*([ap])\.?\s*m/i);
  if (cst) snap.calls = tidyTime(cst[1], cst[2], cst[3]);

  const tL = line(/activity totals/i);
  const tx = tL.match(/texts\s+(\d+)/i), em = tL.match(/emails\s+(\d+)/i), tk = tL.match(/tasks completed\s+(\d+)/i);
  today.texts = tx ? +tx[1] : sum(people, 'texts');
  today.emails = em ? +em[1] : sum(people, 'emails');
  today.tasks = tk ? +tk[1] : sum(people, 'tasks');

  const viL = line(/Videos Sent/i);
  const vt = viL.match(/(\d+)\s+today\s*\/\s*(\d+)\s+MTD\s*\(LFS\s+(\d+)\/(\d+),\s*LCD\s+(\d+)\/(\d+),\s*SFS\s+(\d+)\/(\d+)\)/i);
  if (vt) today.videos = { today: +vt[1], mtd: +vt[2], by: { LFS: [+vt[3], +vt[4]], LCD: [+vt[5], +vt[6]], SFS: [+vt[7], +vt[8]] } };
  else {
    today.videos = { today: sum(people, 'videos'), mtd: sum(people, 'videosMTD'),
      by: Object.fromEntries(STORES.map(s => { const l = people.filter(p => p.store === s); return [s, [sum(l, 'videos'), sum(l, 'videosMTD')]]; })) };
    if (C.videos !== undefined) warnings.push('Videos summary line not found; summed from salesperson rows.');
  }
  const vst = viL.match(/~?\s*(\d{1,2}):(\d{2})\s*([ap])\.?\s*m/i);
  if (vst) snap.videos = tidyTime(vst[1], vst[2], vst[3]);

  // CRM dashboard "Today's Activities" totals, one line per store:
  // "CRM TODAY (LFS) — ...: Calls Out 12, Calls Out (Verified) 3, Texts Out 87, Emails Out 13, Videos Sent 1, Appointments Created 4."
  const crm = {};
  for (const s of STORES) {
    const l = line(new RegExp(`^CRM TODAY \\(${s}\\)`, 'i'));
    if (!l) continue;
    const grab = re => { const m = l.match(re); return m ? +m[1] : null; };
    crm[s] = {
      callsOut: grab(/calls out\s+(\d+)/i), callsVerified: grab(/verified\)?\s+(\d+)/i),
      textsOut: grab(/texts out\s+(\d+)/i), emailsOut: grab(/emails out\s+(\d+)/i),
      videosSent: grab(/videos sent\s+(\d+)/i), apptsCreated: grab(/appointments created\s+(\d+)/i),
    };
  }
  if (!Object.keys(crm).length) warnings.push('CRM summary line not found; LFS board activity blocks fall back to salesperson sums.');

  // Street purchases: excluded from all sold counts; tracked separately (MTD counts per store + today's deals).
  // Fourth "Store | Customer" table (when present): today's street purchases (Store | Customer | Salesperson | Vehicle bought).
  const street = { mtd: {}, today: [] };
  const stL = line(/^STREET PURCHASES MTD/i);
  const stm = stL.match(/LFS\s+(\d+),\s*LCD\s+(\d+),\s*SFS\s+(\d+)/i);
  if (stm) { street.mtd = { LFS: +stm[1], LCD: +stm[2], SFS: +stm[3] }; }
  if (tbl[3] !== undefined) street.today.push(...readTable(tbl[3], (r, sc) => ({ store: sc, customer: str(r[1]), sp: str(r[2]), vehicle: str(r[3]) })));

  // Internet/OEM leads per store (added Dec 29, 2026, Shelby — replaces the page-1 Appointments panel on the sales boards):
  // "LEADS (LFS) — Dec 29: Internet/OEM leads today 4, MTD 61, Avg days to close 6.2."
  // Avg days to close = average days from lead creation to sold date, Internet/OEM leads sold MTD.
  const leads = {};
  for (const s of STORES) {
    const l = line(new RegExp(`^LEADS \\(${s}\\)`, 'i'));
    if (!l) continue;
    const grab = re => { const m = l.match(re); return m ? +m[1] : null; };
    leads[s] = {
      today: grab(/leads today\s+(\d+)/i),
      mtd: grab(/,\s*MTD\s+(\d+)/i),
      avgDays: grab(/avg days to close\s+([\d.]+)/i),
    };
  }

  // asOf: the deals snapshot time in Central time
  let asOf = receivedAt;
  if (snap.deals) {
    const [, h, m, ap] = snap.deals.match(/(\d+):(\d+) (AM|PM)/);
    const hh = (+h % 12) + (ap === 'PM' ? 12 : 0);
    const p2 = n => String(n).padStart(2, '0');
    asOf = `${period.year}-${p2(period.month)}-${p2(period.day)}T${p2(hh)}:${m}:00${chicagoOffset(period.year, period.month, period.day)}`;
  }

  // Sanity check: standings + house rows should add up to the store totals
  for (const s of STORES) {
    const t = sum([...people, ...house].filter(p => p.store === s), 'units');
    if (Math.abs(t - stores[s].units) > 0.01) warnings.push(`${s}: salesperson rows add to ${t} units but the store total is ${stores[s].units}.`);
  }
  if (!people.length) throw new Error('No salesperson rows found on the Sales Board sheet.');

  return { schema: 1, source: 'workbook', asOf, receivedAt, period, snap, stores, people, house, sold, appts, visits, today, crm: Object.keys(crm).length ? crm : null, crmAppts, street, leads: Object.keys(leads).length ? leads : null, warnings };
}
function sum(list, k) { return list.reduce((a, p) => a + (Number(p[k]) || 0), 0); }
