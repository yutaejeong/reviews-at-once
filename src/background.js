/* Service worker: talks to Kakao Map on behalf of the content script. */
importScripts("match.js");

const M = self.RAOMatch;
// Search goes through our relay (api/places.js), or straight to the official
// Kakao Local API when the user saved their own REST API key (options page).
const RELAY_URL = "https://reviews-at-once.vercel.app/api/places";
const SEARCH_URL = "https://dapi.kakao.com/v2/local/search/keyword.json";
const KEY_NAME = "kakaoRestKey";
const REVIEWS_URL = "https://place.map.kakao.com/places/tab/reviews/kakaomap/";
const MATCH_TTL_MS = 6 * 60 * 60 * 1000;
const REVIEW_TTL_MS = 5 * 60 * 1000;

const reviewCache = new Map(); // url -> { at, data }

/** Search is unavailable: offer an own API key or a pasted link instead. */
function keyError(message) {
  return Object.assign(new Error(message), { code: "KEY", fatal: true });
}

async function fetchJson(url, { timeout = 10000, headers = {}, ...init } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      ...init,
      headers: { Accept: "application/json", ...headers },
      credentials: "omit",
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status, body });
    }
    return await res.json();
  } catch (e) {
    if (e.name === "AbortError") throw new Error("요청 시간이 초과됐어요");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function ownKey() {
  return (await chrome.storage.local.get(KEY_NAME))[KEY_NAME] || null;
}

/** Sends only what matching needs, not e.g. the Naver place id. */
async function relay({ place, query }) {
  const { name, category, address, roadAddress, phone, lat, lon } = place || {};
  try {
    return await fetchJson(RELAY_URL, {
      method: "POST",
      timeout: 35000, // the relay may try several queries
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, place: { name, category, address, roadAddress, phone, lat, lon } }),
    });
  } catch (e) {
    throw keyError(
      e.status === 429
        ? "검색을 너무 자주 했어요. 잠시 뒤에 다시 시도해 주세요."
        : "지금은 장소 검색 서버를 쓸 수 없어요. 잠시 뒤에 다시 시도하거나 내 카카오 API 키를 등록해 주세요."
    );
  }
}

/** Keyword search with the user's own key. */
async function kakaoSearch(query, { near = null, key }) {
  const params = M.searchParams(query, near);
  try {
    const json = await fetchJson(`${SEARCH_URL}?${params}`, { headers: { Authorization: `KakaoAK ${key}` } });
    return (json.documents || []).map(M.normalizeKakaoPlace);
  } catch (e) {
    throw explainSearchError(e);
  }
}

function explainSearchError(e) {
  const code = e.body?.code;
  if (e.status === 401) return keyError("카카오 REST API 키가 올바르지 않아요. 설정에서 다시 확인해 주세요.");
  if (code === -10 || e.status === 429) return keyError("오늘 쓸 수 있는 카카오 API 호출 한도를 넘었어요.");
  if (e.status === 403) {
    const detail = e.body?.msg || e.body?.message;
    return keyError(
      `카카오가 이 키의 사용을 거부했어요. 카카오 디벨로퍼스에서 '카카오맵 > 사용 설정'이 켜져 있는지 확인해 주세요.${detail ? ` (${detail})` : ""}`
    );
  }
  return e;
}

async function matchPlace(place) {
  const ovKey = `override:${place.naverId}`;
  const stored = await chrome.storage.local.get(ovKey);
  if (stored[ovKey]) return { status: "matched", place: stored[ovKey], manual: true, candidates: [] };

  const cacheKey = `match:${place.naverId}`;
  const cached = (await chrome.storage.session.get(cacheKey))[cacheKey];
  if (cached && Date.now() - cached.at < MATCH_TTL_MS) return cached.result;

  const key = await ownKey();
  const { result, complete } = key
    ? await M.findPlace(place, (q) => kakaoSearch(q, { near: place, key }))
    : { result: await relay({ place }), complete: true };
  // Don't remember a "not found" that may only be a network hiccup.
  if (result.status === "matched" || complete) {
    await chrome.storage.session.set({ [cacheKey]: { at: Date.now(), result } });
  }
  return result;
}

async function manualSearch(query, place) {
  const key = await ownKey();
  if (!key) return (await relay({ place, query })).candidates;
  const raw = await kakaoSearch(query, { key });
  return M.rankCandidates(place, raw).candidates.slice(0, 10);
}

async function getReviews({ kakaoId, order = "RECOMMENDED", photoOnly = false, cursor = null }) {
  if (!/^\d+$/.test(String(kakaoId))) throw new Error("잘못된 장소 ID");
  const params = new URLSearchParams({
    order: order === "LATEST" ? "LATEST" : "RECOMMENDED",
    only_photo_review: photoOnly ? "true" : "false",
  });
  if (cursor) params.set("previous_last_review_id", String(cursor));
  const url = `${REVIEWS_URL}${kakaoId}?${params}`;
  const hit = reviewCache.get(url);
  if (hit && Date.now() - hit.at < REVIEW_TTL_MS) return hit.data;
  const data = await fetchJson(url, { headers: { pf: "PC" } });
  reviewCache.set(url, { at: Date.now(), data });
  if (reviewCache.size > 100) reviewCache.delete(reviewCache.keys().next().value);
  return data;
}

/** Connect a place by its Kakao Map link; works without an API key. */
async function placeFromLink(link) {
  const id = M.parseKakaoLink(link);
  if (!id) throw new Error("카카오맵 장소 링크가 아니에요. place.map.kakao.com/숫자 형태의 주소를 붙여 넣어 주세요.");
  try {
    await getReviews({ kakaoId: id }); // reject a dead link before it is remembered
  } catch (e) {
    throw e.status === 404 ? new Error("이 링크의 카카오맵 장소를 찾지 못했어요.") : e;
  }
  return M.normalizeKakaoPlace({ id, place_name: `카카오맵 장소 ${id}` });
}

/** Saves the key only after Kakao accepted it. */
async function saveKey(raw) {
  const key = String(raw || "").trim();
  if (!/^[\w-]+$/.test(key)) throw new Error("REST API 키를 다시 확인해 주세요.");
  await kakaoSearch("카카오", { key });
  await chrome.storage.local.set({ [KEY_NAME]: key });
  return true;
}

const handlers = {
  link: (msg) => placeFromLink(msg.link),
  saveKey: (msg) => saveKey(msg.key),
  openOptions: async () => {
    await chrome.runtime.openOptionsPage();
    return true;
  },
  match: (msg) => matchPlace(msg.place),
  search: (msg) => manualSearch(msg.query, msg.place),
  reviews: (msg) => getReviews(msg),
  select: async (msg) => {
    await chrome.storage.local.set({ [`override:${msg.naverId}`]: msg.kakao });
    await chrome.storage.session.remove(`match:${msg.naverId}`);
    return true;
  },
  reset: async (msg) => {
    await chrome.storage.local.remove(`override:${msg.naverId}`);
    await chrome.storage.session.remove(`match:${msg.naverId}`);
    return true;
  },
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handler = msg && handlers[msg.type];
  if (!handler) return false;
  Promise.resolve()
    .then(() => handler(msg))
    .then((data) => sendResponse({ ok: true, data }))
    .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e), code: e && e.code }));
  return true;
});
