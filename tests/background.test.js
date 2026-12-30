const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = path.join(__dirname, "..", "src");
const PLACE = { naverId: "1", name: "바다와풍경", address: "경기 화성시 서신면 제부리 290-6", lat: 37.16, lon: 126.62 };
const DOC = { id: "22400284", place_name: "바다와풍경", x: "126.62", y: "37.16", category_name: "음식점 > 카페" };

/** Loads the service worker with fake chrome.storage and fetch. */
function worker(respond, local = {}) {
  const area = (data) => ({
    data,
    get: async (k) => (k in data ? { [k]: data[k] } : {}),
    set: async (o) => void Object.assign(data, o),
    remove: async (k) => void delete data[k],
  });
  const calls = [];
  let listener;
  const ctx = vm.createContext({
    URLSearchParams, URL, AbortController, setTimeout, clearTimeout,
    fetch: async (url, opt) => {
      calls.push({ url: new URL(url), headers: opt.headers });
      const { status = 200, body } = respond(new URL(url), opt);
      return { ok: status < 400, status, json: async () => body };
    },
    chrome: {
      storage: { local: area(local), session: area({}) },
      runtime: { onMessage: { addListener: (f) => (listener = f) } },
    },
  });
  ctx.self = ctx;
  ctx.importScripts = (f) => vm.runInContext(fs.readFileSync(path.join(SRC, f), "utf8"), ctx);
  ctx.importScripts("background.js");
  return { calls, local, send: (msg) => new Promise((res) => listener(msg, null, res)) };
}

test("match searches the official API near the place, with the saved key", async () => {
  const w = worker(() => ({ body: { documents: [DOC] } }), { kakaoRestKey: "abc" });
  const res = await w.send({ type: "match", place: PLACE });
  assert.equal(res.data.status, "matched");
  assert.equal(res.data.place.id, "22400284");
  assert.equal(w.calls.length, 1);
  const { url, headers } = w.calls[0];
  assert.equal(url.origin + url.pathname, "https://dapi.kakao.com/v2/local/search/keyword.json");
  assert.equal(url.searchParams.get("x"), "126.62");
  assert.equal(url.searchParams.get("y"), "37.16");
  assert.equal(headers.Authorization, "KakaoAK abc");
});

test("without a key the relay does the search in one request", async () => {
  const result = { status: "matched", place: { id: "22400284" }, candidates: [] };
  const w = worker((url, opt) => {
    assert.equal(opt.method, "POST");
    assert.equal(url.search, "", "the viewed place must not be in the URL");
    assert.equal(JSON.parse(opt.body).place.naverId, undefined);
    return { body: JSON.parse(opt.body).query ? { candidates: [{ id: "7" }] } : result };
  });
  assert.equal((await w.send({ type: "match", place: PLACE })).data.place.id, "22400284");
  assert.equal((await w.send({ type: "search", query: "q", place: PLACE })).data[0].id, "7");
  assert.equal(w.calls.length, 2);
  assert.ok(w.calls.every((c) => c.url.pathname === "/api/places" && !c.headers.Authorization));
});

test("a failing relay offers the alternatives; remembered places need no search", async () => {
  const down = worker(() => ({ status: 503, body: {} }));
  assert.equal((await down.send({ type: "match", place: PLACE })).code, "KEY");
  const w = worker(() => assert.fail("no request expected"), { "override:2": { id: "9" } });
  assert.equal((await w.send({ type: "match", place: { ...PLACE, naverId: "2" } })).data.place.id, "9");
});

test("a rejected key stops after one request", async () => {
  for (const [status, body] of [[401, { code: -401 }], [403, { code: -3 }], [400, { code: -10 }]]) {
    const w = worker(() => ({ status, body }), { kakaoRestKey: "abc" });
    assert.equal((await w.send({ type: "match", place: PLACE })).code, "KEY");
    assert.equal(w.calls.length, 1);
  }
});

test("saveKey stores only a key Kakao accepts", async () => {
  const bad = worker(() => ({ status: 401, body: {} }));
  assert.equal((await bad.send({ type: "saveKey", key: "nope" })).ok, false);
  assert.equal(bad.local.kakaoRestKey, undefined);
  const good = worker(() => ({ body: { documents: [] } }));
  assert.equal((await good.send({ type: "saveKey", key: " abc " })).ok, true);
  assert.equal(good.local.kakaoRestKey, "abc");
});

test("link connects a place without a key and never sends the key to the review API", async () => {
  const w = worker(() => ({ body: { reviews: [] } }), { kakaoRestKey: "abc" });
  const res = await w.send({ type: "link", link: "https://place.map.kakao.com/22400284#review" });
  assert.equal(res.data.id, "22400284");
  assert.equal(w.calls[0].url.hostname, "place.map.kakao.com");
  assert.equal(w.calls[0].headers.Authorization, undefined);
  assert.equal((await w.send({ type: "link", link: "https://example.com/1" })).ok, false);
});
