import { getStore } from "@netlify/blobs";
import { hasAccess } from "../lib/service-cdjr-access.mjs";

// GET with header x-view-token (earned at service-cdjr-unlock) -> the stored feed JSON.
export default async (req) => {
  if (!hasAccess(req)) return new Response("Unauthorized", { status: 401, headers: { "cache-control": "no-store" } });
  const store = getStore("lcdjr-service-board");
  let feed = { days: {} };
  try { feed = (await store.get("feed", { type: "json" })) || { days: {} }; }
  catch { return new Response("Feed unavailable", { status: 502, headers: { "cache-control": "no-store" } }); }
  return Response.json(feed, { headers: { "cache-control": "no-store" } });
};
