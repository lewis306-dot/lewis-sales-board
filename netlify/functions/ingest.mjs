// POST /api/ingest — Muse (or later the Tekion sync) sends the latest data here.
// Auth:  Authorization: Bearer <INGEST_TOKEN>
// Body:  the Sales Score Board .xlsx (raw bytes, or multipart field "file"), or the board JSON.
import { getStore } from '@netlify/blobs';
import { parseWorkbook } from '../lib/parse-workbook.mjs';
import { sanitize } from '../lib/sanitize.mjs';
import { same, json } from '../lib/auth.mjs';

const MAX_BYTES = 10 * 1024 * 1024;

export default async (req) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'Use POST.' }, 405);
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') || req.headers.get('x-ingest-token');
  if (!process.env.INGEST_TOKEN) return json({ ok: false, error: 'INGEST_TOKEN is not set on the site.' }, 500);
  if (!same(token, process.env.INGEST_TOKEN)) return json({ ok: false, error: 'Unauthorized.' }, 401);

  const receivedAt = new Date().toISOString();
  const type = (req.headers.get('content-type') || '').toLowerCase();
  try {
    let feed;
    if (type.includes('application/json')) {
      const text = await req.text();
      if (text.length > MAX_BYTES) return json({ ok: false, error: 'Body too large.' }, 413);
      feed = { ...JSON.parse(text), receivedAt, source: 'json' };
    } else {
      let buf;
      if (type.includes('multipart/form-data')) {
        const form = await req.formData();
        const file = form.get('file') || [...form.values()].find(v => typeof v === 'object');
        if (!file) return json({ ok: false, error: 'No file in the form (use field name "file").' }, 400);
        buf = Buffer.from(await file.arrayBuffer());
      } else {
        buf = Buffer.from(await req.arrayBuffer());
      }
      if (!buf.length) return json({ ok: false, error: 'Empty body.' }, 400);
      if (buf.length > MAX_BYTES) return json({ ok: false, error: 'File too large.' }, 413);
      if (buf[0] !== 0x50 || buf[1] !== 0x4b) return json({ ok: false, error: 'Not an .xlsx file. Send the workbook or JSON.' }, 415);
      feed = await parseWorkbook(buf, { receivedAt });
    }
    const clean = sanitize(feed);
    const store = getStore({ name: 'sales-board', consistency: 'strong' });
    await store.setJSON('latest', clean);
    await store.setJSON(`history/${receivedAt}`, clean);
    return json({ ok: true, receivedAt, asOf: clean.asOf, period: clean.period, salespeople: clean.people.length,
      units: Object.values(clean.stores).reduce((a, s) => a + (s.units || 0), 0), warnings: clean.warnings });
  } catch (e) {
    return json({ ok: false, error: e.message }, e.status || 422);
  }
};

export const config = { path: '/api/ingest' };
