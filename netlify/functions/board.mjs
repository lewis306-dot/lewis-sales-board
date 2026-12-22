// GET /api/board — latest snapshot for the TV board.
// GET /api/status — when the last upload arrived, how old it is, and any parser warnings.
// If BOARD_VIEW_KEY is set, both need ?key=<BOARD_VIEW_KEY> (the board page passes along its own ?key=).
import { getStore } from '@netlify/blobs';
import { same, json } from '../lib/auth.mjs';

// The CDJR sales board lives on its own site (cdjr-sales-board.netlify.app) and reads this
// feed cross-origin; the view key still gates the data.
const J = (body, status = 200) => { const r = json(body, status); r.headers.set('Access-Control-Allow-Origin', '*'); return r; };

export default async (req) => {
  const url = new URL(req.url);
  const viewKey = process.env.BOARD_VIEW_KEY;
  if (viewKey && !same(url.searchParams.get('key'), viewKey)) return J({ error: 'Unauthorized.' }, 401);
  const latest = await getStore({ name: 'sales-board', consistency: 'strong' }).get('latest', { type: 'json' });
  if (url.pathname.endsWith('/status')) {
    if (!latest) return J({ ok: false, message: 'No upload yet.' }, 404);
    const ageMin = Math.round((Date.now() - new Date(latest.receivedAt).getTime()) / 60000);
    return J({ ok: ageMin <= 150, receivedAt: latest.receivedAt, asOf: latest.asOf, ageMinutes: ageMin, source: latest.source, warnings: latest.warnings });
  }
  if (!latest) return J({ error: 'No upload yet.' }, 404);
  return J(latest);
};

export const config = { path: ['/api/board', '/api/status'] };
