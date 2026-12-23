// /api/transit on the hosted site (Cloudflare Pages Function): the same job as serve.py's transit()
// on the local server. It asks Transitous (https://transitous.org) for train and bus connections,
// with the contact its usage policy asks for, which never reaches the browser.
//
// Needs, set up once in Cloudflare (see "Hosting" in the README):
//   - the secret TRANSITOUS_CONTACT (email address or website)
//   - a KV namespace bound as TRANSIT (wrangler.toml), which holds the 1-hour cache and the daily count
// Without either, it answers {"error": "unavailable"} and the page falls back to the rough estimate.

const TRANSITOUS_PLAN = "https://api.transitous.org/api/v5/plan";
const APP_NAME = "RoadRallye/1.0";
const CACHE_SECONDS = 3600;
// Transitous asks apps above about 720 trip searches a day to talk to them first; stay well below.
// KV is only eventually consistent across Cloudflare's locations, so a busy day can go a little over.
export const DAILY_LIMIT = 300;
// One search covers the two days after the drop-off, so a better connection the next morning shows up.
const SEARCH_WINDOW_SECONDS = 48 * 3600;
const TIMEOUT_MS = 40000;

const COORD = /^-?\d{1,3}(\.\d+)?,-?\d{1,3}(\.\d+)?$/;
const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/;

const json = (status, body) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });

export async function onRequestGet({ request, env }) {
  const query = new URL(request.url).searchParams;
  const params = {
    fromPlace: query.get("from") || "",
    toPlace: query.get("to") || "",
    time: query.get("time") || "",
  };
  if (!(COORD.test(params.fromPlace) && COORD.test(params.toPlace) && ISO_TIME.test(params.time))) {
    return json(400, { error: "bad-request" });
  }
  const contact = (env.TRANSITOUS_CONTACT || "").trim();
  const store = env.TRANSIT;
  if (!contact || !store) return json(503, { error: "unavailable" });

  params.searchWindow = String(SEARCH_WINDOW_SECONDS);
  const key = new URLSearchParams(params).toString();
  const cached = await store.get(`plan:${key}`);
  if (cached !== null) return json(200, cached);

  const countKey = `count:${new Date().toISOString().slice(0, 10)}`;
  const count = Number(await store.get(countKey)) || 0;
  if (count >= DAILY_LIMIT) return json(429, { error: "limit" });
  // KV allows one write a second per key; a refused write only means this search goes uncounted.
  await store.put(countKey, String(count + 1), { expirationTtl: 2 * 86400 }).catch(() => {});

  const upstream = `${TRANSITOUS_PLAN}?${new URLSearchParams({ ...params, language: "en" })}`;
  let body;
  try {
    const resp = await fetch(upstream, {
      headers: { "User-Agent": `${APP_NAME} (${contact})`, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!resp.ok) return json(502, { error: "upstream", status: resp.status });
    body = await resp.text();
  } catch (e) {
    return json(502, { error: "upstream" });
  }

  await store.put(`plan:${key}`, body, { expirationTtl: CACHE_SECONDS }).catch(() => {});
  return json(200, body);
}
