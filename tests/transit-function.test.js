// Run with: node --test tests/transit-function.test.js
// The hosted /api/transit (functions/api/transit.js), with a fake KV store and a fake Transitous.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "functions", "api", "transit.js")).href);

const QUERY = "from=52.52,13.37&to=48.14,11.56&time=2026-12-20T10%3A00%3A00%2B01%3A00";
const request = (query = QUERY) => ({ request: new Request(`https://example.test/api/transit?${query}`) });

function fakeStore(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get: async (k) => (data.has(k) ? data.get(k) : null),
    put: async (k, v) => void data.set(k, v),
  };
}

function fakeTransitous(t, { status = 200, body = '{"itineraries":[]}' } = {}) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(body, { status });
  });
  return calls;
}

const env = (store) => ({ TRANSITOUS_CONTACT: "me@example.test", TRANSIT: store });

test("asks Transitous with the contact in the User-Agent, never in the answer", async (t) => {
  const { onRequestGet } = await load();
  const calls = fakeTransitous(t);
  const resp = await onRequestGet({ ...request(), env: env(fakeStore()) });
  assert.equal(resp.status, 200);
  assert.equal(await resp.text(), '{"itineraries":[]}');
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get("fromPlace"), "52.52,13.37");
  assert.equal(url.searchParams.get("searchWindow"), String(48 * 3600));
  assert.match(calls[0].init.headers["User-Agent"], /\(me@example\.test\)$/);
  assert.ok(!calls[0].url.includes("example.test"));
});

test("answers a repeated search from the cache without counting it", async (t) => {
  const { onRequestGet } = await load();
  const calls = fakeTransitous(t);
  const store = fakeStore();
  await onRequestGet({ ...request(), env: env(store) });
  const again = await onRequestGet({ ...request(), env: env(store) });
  assert.equal(again.status, 200);
  assert.equal(calls.length, 1);
  const counts = [...store.data].filter(([k]) => k.startsWith("count:"));
  assert.deepEqual(counts.map(([, v]) => v), ["1"]);
});

test("stops at the daily limit", async (t) => {
  const { onRequestGet, DAILY_LIMIT } = await load();
  const calls = fakeTransitous(t);
  const today = new Date().toISOString().slice(0, 10);
  const store = fakeStore({ [`count:${today}`]: String(DAILY_LIMIT) });
  const resp = await onRequestGet({ ...request(), env: env(store) });
  assert.equal(resp.status, 429);
  assert.deepEqual(await resp.json(), { error: "limit" });
  assert.equal(calls.length, 0);
});

test("refuses anything but coordinates and a time", async (t) => {
  const { onRequestGet } = await load();
  const calls = fakeTransitous(t);
  const resp = await onRequestGet({ ...request("from=Berlin&to=48.14,11.56&time=tomorrow"), env: env(fakeStore()) });
  assert.equal(resp.status, 400);
  assert.deepEqual(await resp.json(), { error: "bad-request" });
  assert.equal(calls.length, 0);
});

test("without its contact or its store it says live times are unavailable", async (t) => {
  const { onRequestGet } = await load();
  fakeTransitous(t);
  for (const e of [{ TRANSIT: fakeStore() }, { TRANSITOUS_CONTACT: "me@example.test" }]) {
    const resp = await onRequestGet({ ...request(), env: e });
    assert.equal(resp.status, 503);
    assert.deepEqual(await resp.json(), { error: "unavailable" });
  }
});

test("a failed search is not cached", async (t) => {
  const { onRequestGet } = await load();
  fakeTransitous(t, { status: 500, body: "oops" });
  const store = fakeStore();
  const resp = await onRequestGet({ ...request(), env: env(store) });
  assert.equal(resp.status, 502);
  assert.deepEqual(await resp.json(), { error: "upstream", status: 500 });
  assert.ok(![...store.data.keys()].some((k) => k.startsWith("plan:")));
});
