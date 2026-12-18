// GET /api/board — latest snapshot for the TV board.
// GET /api/status — when the last upload arrived, how old it is, and any parser warnings.
// If BOARD_VIEW_KEY is set, both need ?key=<BOARD_VIEW_KEY> (the board page passes along its own ?key=).
import { getStore } from '@netlify/blobs';
import { same, json } from '../lib/auth.mjs';

export default async (req) => {
  const url = new URL(req.url);
  const viewKey = process.env.BOARD_VIEW_KEY;
  if (viewKey && !same(url.searchParams.get('key'), viewKey)) return json({ error: 'Unauthorized.' }, 401);
  const latest = await getStore({ name: 'sales-board', consistency: 'strong' }).get('latest', { type: 'json' });
  if (url.pathname.endsWith('/status')) {
    if (!latest) return json({ ok: false, message: 'No upload yet.' }, 404);
    const ageMin = Math.round((Date.now() - new Date(latest.receivedAt).getTime()) / 60000);
    return json({ ok: ageMin <= 150, receivedAt: latest.receivedAt, asOf: latest.asOf, ageMinutes: ageMin, source: latest.source, warnings: latest.warnings });
  }
  if (!latest) return json({ error: 'No upload yet.' }, 404);
  return json(latest);
};

export const config = { path: ['/api/board', '/api/status'] };
