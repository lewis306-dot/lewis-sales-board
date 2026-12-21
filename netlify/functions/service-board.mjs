import { getStore } from "@netlify/blobs";

// GET ?key=<VIEW_KEY> -> the stored feed JSON.
export default async (req) => {
  const key = new URL(req.url).searchParams.get("key") || "";
  if (!process.env.SERVICE_VIEW_KEY || key !== process.env.SERVICE_VIEW_KEY)
    return new Response("Unauthorized", { status: 401 });
  const store = getStore("lfs-service-board");
  let feed = { days: {} };
  try { feed = (await store.get("feed", { type: "json" })) || { days: {} }; } catch {}
  return Response.json(feed, { headers: { "cache-control": "no-store" } });
};
