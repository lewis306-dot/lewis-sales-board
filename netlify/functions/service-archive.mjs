import { getStore } from "@netlify/blobs";
import { same, json } from "../lib/auth.mjs";
import { hasAccess } from "../lib/service-access.mjs";

// Month archive for the Lewis Ford Service Appointment board (built Jan 1, 2027, Shelby's request —
// same pattern as the Sales boards and Manager Scoreboard archives).
// Blobs store "lfs-service-board" (shared with the live feed; the live "feed" key is never touched here):
//   archive/<YYYY-MM>                        -> { days: { "YYYY-MM-DD": {walkIns, appts} } } for the month's captured days
//   archive/<YYYY-MM>/recalc-<start>_<end>   -> the same shape for a recalculated range
//   archive-requests                         -> [{id, month, start, end, status, requestedAt, doneAt}]
// Routes (path /.netlify/functions/service-archive):
//   GET  ?month=YYYY-MM[&range=<start>_<end>]   header x-view-token   -> the stored days payload
//   GET  ?month=YYYY-MM&list=1                  header x-view-token   -> {snapshot, recalcs:[{start,end}]}
//   POST {type:"recalc-request", month, start, end}        x-view-token   -> record a recalculation request
//   POST {type:"snapshot", month, payload}                 x-ingest-token -> store the final snapshot
//   POST {type:"recalc-result", month, start, end, payload} x-ingest-token -> store a recalc variant, mark its request done
//   GET  ?requests=pending                                 x-ingest-token -> pending recalc requests
// Write auth: x-ingest-token against the SERVICE_INGEST_TOKEN env var, the same token the board's ingest uses.
// 401s report token lengths only.

const MONTH = /^\d{4}-\d{2}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const store = () => getStore("lfs-service-board");

function ingestAuth(req) {
  const sent = (req.headers.get("x-ingest-token") || "").trim();
  const expected = (process.env.SERVICE_INGEST_TOKEN || "").trim();
  return { ok: !!expected && same(sent, expected), sentLength: sent.length, expectedLength: expected.length };
}

const snapKey = (month) => `archive/${month}`;
const recalcKey = (month, start, end) => `archive/${month}/recalc-${start}_${end}`;

export default async (req) => {
  const url = new URL(req.url);
  const data = store();

  if (req.method === "GET" && url.searchParams.get("requests") === "pending") {
    const auth = ingestAuth(req);
    if (!auth.ok) return json({ error: "Unauthorized.", sentLength: auth.sentLength, expectedLength: auth.expectedLength }, 401);
    const reqs = (await data.get("archive-requests", { type: "json" }).catch(() => null)) || [];
    return json({ ok: true, pending: reqs.filter((r) => r.status === "pending") });
  }

  if (req.method === "GET") {
    if (!hasAccess(req)) return json({ error: "Unauthorized." }, 401);
    const month = url.searchParams.get("month") || "";
    if (!MONTH.test(month)) return json({ error: "Bad month." }, 400);
    if (url.searchParams.get("list")) {
      const snapshot = Boolean(await data.getMetadata(snapKey(month)).catch(() => null));
      const { blobs } = await data.list({ prefix: `archive/${month}/recalc-` });
      const recalcs = blobs.map((b) => {
        const m = b.key.match(/recalc-(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/);
        return m ? { start: m[1], end: m[2] } : null;
      }).filter(Boolean);
      return json({ ok: true, month, snapshot, recalcs });
    }
    const range = url.searchParams.get("range") || "";
    let key = snapKey(month);
    if (range) {
      const [start, end] = range.split("_");
      if (!DATE.test(start || "") || !DATE.test(end || "")) return json({ error: "Bad range." }, 400);
      key = recalcKey(month, start, end);
    }
    const payload = await data.get(key, { type: "json" }).catch(() => null);
    if (!payload) return json({ error: "No archived data for that month." }, 404);
    return json(payload);
  }

  if (req.method === "POST") {
    let body;
    try { body = await req.json(); } catch { return json({ error: "Bad JSON." }, 400); }

    if (body && body.type === "recalc-request") {
      if (!hasAccess(req)) return json({ error: "Unauthorized." }, 401);
      const { month, start, end } = body;
      if (!MONTH.test(month || "") || !DATE.test(start || "") || !DATE.test(end || "") || start > end)
        return json({ error: "Bad month or range." }, 400);
      if (!start.startsWith(month) || !end.startsWith(month))
        return json({ error: "Range must sit inside the archived month." }, 400);
      const reqs = (await data.get("archive-requests", { type: "json" }).catch(() => null)) || [];
      const dupe = reqs.find((r) => r.month === month && r.start === start && r.end === end && r.status === "pending");
      if (dupe) return json({ ok: true, alreadyPending: true, id: dupe.id });
      const entry = { id: `${Date.now()}`, month, start, end, status: "pending", requestedAt: new Date().toISOString(), doneAt: null };
      reqs.push(entry);
      await data.setJSON("archive-requests", reqs);
      return json({ ok: true, id: entry.id });
    }

    if (body && (body.type === "snapshot" || body.type === "recalc-result")) {
      const auth = ingestAuth(req);
      if (!auth.ok) return json({ error: "Unauthorized.", sentLength: auth.sentLength, expectedLength: auth.expectedLength }, 401);
      const { month, payload } = body;
      if (!MONTH.test(month || "") || !payload || !payload.days || typeof payload.days !== "object" || !Object.keys(payload.days).length)
        return json({ error: "Expected a month and a payload with a non-empty days object." }, 400);
      const stored = { days: payload.days, generatedAt: new Date().toISOString(), archiveOf: month };
      if (body.type === "snapshot") {
        await data.setJSON(snapKey(month), stored);
        return json({ ok: true, archived: month, days: Object.keys(payload.days).length });
      }
      const { start, end } = body;
      if (!DATE.test(start || "") || !DATE.test(end || "")) return json({ error: "Bad range." }, 400);
      stored.archiveRange = [start, end];
      await data.setJSON(recalcKey(month, start, end), stored);
      const reqs = (await data.get("archive-requests", { type: "json" }).catch(() => null)) || [];
      const hit = reqs.find((r) => r.month === month && r.start === start && r.end === end && r.status === "pending");
      if (hit) { hit.status = "done"; hit.doneAt = new Date().toISOString(); await data.setJSON("archive-requests", reqs); }
      return json({ ok: true, archived: month, range: [start, end] });
    }

    return json({ error: "Unknown archive request." }, 400);
  }

  return json({ error: "Method not allowed." }, 405);
};
