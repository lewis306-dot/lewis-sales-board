import { getStore } from "@netlify/blobs";
import { forgetOldTries } from "../lib/service-cdjr-access.mjs";

// Only what the board shows is stored; anything else in an upload (phone, email, VIN...) is dropped.
const FIELDS = ["time", "customer", "vehicle", "type", "status", "advisor"];
const trim = (a) => Object.fromEntries(FIELDS.map((k) => [k, a?.[k] ?? ""]));

// POST { days: { "YYYY-MM-DD": { walkIns: n, appts: [...] } } } with header x-ingest-token.
// Merges the posted days into the stored feed and prunes days older than yesterday (Central).
export default async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const token = req.headers.get("x-ingest-token") || "";
  if (!process.env.SERVICE_CDJR_INGEST_TOKEN || token !== process.env.SERVICE_CDJR_INGEST_TOKEN)
    return new Response("Unauthorized", { status: 401 });

  let payload;
  try { payload = await req.json(); } catch { return new Response("Bad JSON", { status: 400 }); }
  if (!payload || typeof payload !== "object" || !payload.days || typeof payload.days !== "object")
    return new Response("Expected {days:{...}}", { status: 400 });

  const store = getStore("lcdjr-service-board");
  let feed = { days: {} };
  try { feed = (await store.get("feed", { type: "json" })) || { days: {} }; } catch {}
  if (!feed.days) feed.days = {};

  for (const [date, day] of Object.entries(payload.days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !day || !Array.isArray(day.appts)) continue;
    feed.days[date] = { walkIns: Number(day.walkIns) || 0, appts: day.appts.map(trim) };
  }

  const nowCT = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Chicago" }));
  const c = new Date(nowCT.getFullYear(), nowCT.getMonth(), nowCT.getDate() - 1);
  const cut = c.getFullYear() + "-" + String(c.getMonth() + 1).padStart(2, "0") + "-" + String(c.getDate()).padStart(2, "0");
  for (const d of Object.keys(feed.days)) if (d < cut) delete feed.days[d];

  feed.generatedAt = new Date().toISOString();
  await store.setJSON("feed", feed);
  try { await forgetOldTries(); } catch {}
  return Response.json({ ok: true, days: Object.keys(feed.days).sort() });
};
