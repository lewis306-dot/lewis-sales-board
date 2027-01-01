// Month archive for the Sales boards (built Dec 31, 2026 — Shelby).
// The live feed ('latest' in this store) is never touched here.
//   archive/<YYYY-MM>                     final month feed (parsed from the month workbook)
//   archive/<YYYY-MM>/recalc-<s>_<e>      feed recalculated for a date range inside the month
//   archive-requests                      [{month, start, end, at, done}] recalc requests from the board pages
// Upload (Bearer INGEST_TOKEN, same token as /api/ingest):
//   POST /api/archive?month=YYYY-MM                 body = the month .xlsx -> stores the final snapshot
//   POST /api/archive?month=YYYY-MM&range=S_E       body = a range .xlsx   -> stores the recalc variant, marks the request done
// Read (view key, same ?key= as /api/board; CORS open like board.mjs because the CDJR
// sales board reads this feed cross-origin):
//   GET /api/archive?month=YYYY-MM&key=             the final snapshot feed
//   GET /api/archive?month=YYYY-MM&range=S_E&key=   a recalc variant feed
//   GET /api/archive?month=YYYY-MM&list=1&key=      { snapshot: bool, recalcs: [{start, end}] }
//   POST /api/archive  JSON {type:"recalc-request", month, start, end, key}  (view key in the body)
// Checker:
//   GET /api/archive?requests=pending  (Bearer INGEST_TOKEN) -> { requests: [...] }
import { getStore } from '@netlify/blobs';
import { parseWorkbook } from '../lib/parse-workbook.mjs';
import { sanitize } from '../lib/sanitize.mjs';
import { same, json } from '../lib/auth.mjs';

const MONTH = /^\d{4}-\d{2}$/;
const RANGE = /^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/;
const MAX_BYTES = 10 * 1024 * 1024;
const J = (body, status = 200) => { const r = json(body, status); r.headers.set('Access-Control-Allow-Origin', '*'); return r; };
const store = () => getStore({ name: 'sales-board', consistency: 'strong' });
const bearer = (req) => (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') || req.headers.get('x-ingest-token');
const ingestOK = (req) => Boolean(process.env.INGEST_TOKEN) && same(bearer(req), process.env.INGEST_TOKEN);
const viewOK = (key) => { const vk = process.env.BOARD_VIEW_KEY; return !vk || same(key || '', vk); };
const inMonth = (month, d) => typeof d === 'string' && d.startsWith(month) && d >= month + '-01' && d <= month + '-31';

async function requests(st) { return (await st.get('archive-requests', { type: 'json' })) || []; }
async function markDone(st, month, start, end) {
  const list = await requests(st);
  let changed = false;
  for (const r of list) if (r.month === month && r.start === start && r.end === end && !r.done) { r.done = new Date().toISOString(); changed = true; }
  if (changed) await st.setJSON('archive-requests', list);
}

export default async (req) => {
  const url = new URL(req.url);
  const st = store();

  if (req.method === 'GET' && url.searchParams.get('requests') === 'pending') {
    if (!ingestOK(req)) return J({ error: 'Unauthorized.', sentLength: (bearer(req) || '').trim().length, expectedLength: (process.env.INGEST_TOKEN || '').length }, 401);
    return J({ ok: true, requests: (await requests(st)).filter((r) => !r.done) });
  }

  if (req.method === 'POST') {
    const type = (req.headers.get('content-type') || '').toLowerCase();
    if (type.includes('application/json')) {
      let b = {};
      try { b = (await req.json()) || {}; } catch {}
      if (b.type === 'recalc-request') {
        if (!viewOK(b.key)) return J({ error: 'Unauthorized.' }, 401);
        const { month, start, end } = b;
        if (!MONTH.test(month || '') || !inMonth(month, start) || !inMonth(month, end) || start > end)
          return J({ error: 'Pick a date range inside the month.' }, 400);
        const list = await requests(st);
        if (!list.some((r) => r.month === month && r.start === start && r.end === end && !r.done)) {
          list.push({ month, start, end, at: new Date().toISOString(), done: null });
          await st.setJSON('archive-requests', list);
        }
        return J({ ok: true, queued: { month, start, end } });
      }
      return J({ error: 'Unknown archive post.' }, 400);
    }
    // Workbook upload (final snapshot or recalc variant).
    if (!ingestOK(req)) return J({ ok: false, error: 'Unauthorized.', sentLength: (bearer(req) || '').trim().length, expectedLength: (process.env.INGEST_TOKEN || '').length }, 401);
    const month = url.searchParams.get('month') || '';
    if (!MONTH.test(month)) return J({ ok: false, error: 'Bad or missing month.' }, 400);
    const range = url.searchParams.get('range') || '';
    let key = 'archive/' + month, rm = null;
    if (range) {
      rm = RANGE.exec(range);
      if (!rm || !inMonth(month, rm[1]) || !inMonth(month, rm[2]) || rm[1] > rm[2]) return J({ ok: false, error: 'Bad range.' }, 400);
      key = `archive/${month}/recalc-${range}`;
    }
    let buf;
    if (type.includes('multipart/form-data')) {
      const form = await req.formData();
      const file = form.get('file') || [...form.values()].find((v) => typeof v === 'object');
      if (!file) return J({ ok: false, error: 'No file in the form (use field name "file").' }, 400);
      buf = Buffer.from(await file.arrayBuffer());
    } else {
      buf = Buffer.from(await req.arrayBuffer());
    }
    if (!buf.length) return J({ ok: false, error: 'Empty body.' }, 400);
    if (buf.length > MAX_BYTES) return J({ ok: false, error: 'File too large.' }, 413);
    if (buf[0] !== 0x50 || buf[1] !== 0x4b) return J({ ok: false, error: 'Not an .xlsx file.' }, 415);
    try {
      const feed = await parseWorkbook(buf, { receivedAt: new Date().toISOString() });
      const clean = sanitize(feed);
      await st.setJSON(key, clean);
      if (rm) await markDone(st, month, rm[1], rm[2]);
      return J({ ok: true, archived: month, range: range || null, asOf: clean.asOf, period: clean.period,
        units: Object.values(clean.stores || {}).reduce((a, s) => a + (s.units || 0), 0), warnings: clean.warnings });
    } catch (e) {
      return J({ ok: false, error: e.message }, e.status || 422);
    }
  }

  if (req.method === 'GET') {
    if (!viewOK(url.searchParams.get('key'))) return J({ error: 'Unauthorized.' }, 401);
    const month = url.searchParams.get('month') || '';
    if (!MONTH.test(month)) return J({ error: 'Bad or missing month.' }, 400);
    if (url.searchParams.get('list')) {
      const { blobs } = await st.list({ prefix: `archive/${month}/` });
      const recalcs = blobs.map((b) => RANGE.exec(b.key.split('/').pop().replace(/^recalc-/, '') || ''))
        .filter(Boolean).map((m) => ({ start: m[1], end: m[2] }));
      const snap = await st.get('archive/' + month, { type: 'json' });
      return J({ ok: true, month, snapshot: Boolean(snap), recalcs });
    }
    const range = url.searchParams.get('range') || '';
    const key = range ? `archive/${month}/recalc-${range}` : 'archive/' + month;
    const feed = await st.get(key, { type: 'json' });
    if (!feed) return J({ error: 'No archived data for that month.' }, 404);
    return J(feed);
  }

  return J({ error: 'Method not allowed.' }, 405);
};

export const config = { path: '/api/archive' };
