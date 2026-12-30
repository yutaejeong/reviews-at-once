const test = require("node:test");
const assert = require("node:assert/strict");
const handler = require("../api/places.js");

const PLACE = { name: "바다와풍경", address: "경기 화성시 서신면 제부리 290-6", lat: 37.16, lon: 126.62 };
const DOC = { id: "22400284", place_name: "바다와풍경", x: "126.62", y: "37.16", category_name: "음식점 > 카페" };

async function call(req, respond) {
  const calls = [];
  const realFetch = global.fetch;
  const realError = console.error;
  const logs = [];
  global.fetch = async (url, opt) => {
    calls.push({ url: new URL(url), headers: opt.headers });
    const { status = 200, body } = respond();
    return { ok: status < 400, status, json: async () => body };
  };
  console.error = (...a) => logs.push(a.join(" "));
  const out = { headers: {}, calls, logs };
  const res = {
    setHeader: (k, v) => (out.headers[k] = v),
    status: (s) => ((out.status = s), res),
    json: (b) => ((out.body = b), res),
  };
  try {
    await handler({ method: "POST", ...req }, res);
  } finally {
    global.fetch = realFetch;
    console.error = realError;
  }
  return out;
}

test.beforeEach(() => (process.env.KAKAO_REST_API_KEY = "secret"));

test("relay matches a place and does not leak the key", async () => {
  const r = await call({ body: { place: PLACE } }, () => ({ body: { documents: [DOC] } }));
  assert.equal(r.status, 200);
  assert.equal(r.body.place.id, "22400284");
  assert.equal(r.calls[0].headers.Authorization, "KakaoAK secret");
  assert.equal(r.calls[0].url.searchParams.get("radius"), "2000");
  assert.ok(!JSON.stringify([r.body, r.headers]).includes("secret"));
});

test("relay answers a manual query", async () => {
  const r = await call({ body: { place: PLACE, query: "카페" } }, () => ({ body: { documents: [DOC] } }));
  assert.equal(r.body.candidates[0].id, "22400284");
  assert.equal(r.calls.length, 1);
});

test("relay rejects bad requests without calling Kakao", async () => {
  const none = () => assert.fail("no request expected");
  assert.equal((await call({ method: "GET" }, none)).status, 405);
  for (const body of [undefined, null, "x", {}, { place: { name: 5 } }, { query: "  " }])
    assert.equal((await call({ body }, none)).status, 400);
});

test("used-up quota stops after one call and logs no place", async () => {
  const r = await call({ body: { place: PLACE } }, () => ({ status: 400, body: { code: -10 } }));
  assert.equal(r.status, 503);
  assert.equal(r.calls.length, 1);
  assert.ok(!r.logs.join().includes(PLACE.name));
});
