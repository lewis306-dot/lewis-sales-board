import { json, same } from "../lib/auth.mjs";
import { configured, servicePin, startTry, viewToken, LIMITS } from "../lib/service-cdjr-access.mjs";

// POST { pin } -> { token } when the 5-digit password is right.
export default async (req, context) => {
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (!configured()) return json({ error: "No password is set up yet. Add SERVICE_CDJR_PIN (5 digits) in Netlify and redeploy." }, 503);
  let pin = "";
  try { pin = String((await req.json()).pin || ""); } catch {}
  if (!/^\d{5}$/.test(pin)) return json({ error: "Enter all 5 digits." }, 400);

  const attempt = await startTry(context?.ip);
  if (attempt.blocked)
    return json({ error: attempt.blocked === "day" ? "Too many wrong tries today. Try again tomorrow." : `Too many wrong tries. Wait ${LIMITS.minutes} minutes.` }, 429);
  if (!same(pin, servicePin())) return json({ error: "That password didn't work." }, 401);
  await attempt.clear();
  return json({ token: viewToken() });
};
