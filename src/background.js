/* Service worker: talks to Kakao Map on behalf of the content script. */
importScripts("match.js");

const M = self.RAOMatch;
const SEARCH_URL = "https://search.map.kakao.com/mapsearch/map.daum";
const REVIEWS_URL = "https://place.map.kakao.com/places/tab/reviews/kakaomap/";
const MATCH_TTL_MS = 6 * 60 * 60 * 1000;
const REVIEW_TTL_MS = 5 * 60 * 1000;

const reviewCache = new Map(); // url -> { at, data }

async function fetchJson(url, { timeout = 10000, headers = {} } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", ...headers },
      credentials: "omit",
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    if (e.name === "AbortError") throw new Error("요청 시간이 초과됐어요");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function kakaoSearch(query) {
  const url = `${SEARCH_URL}?q=${encodeURIComponent(query)}&msFlag=A&sort=0`;
  const json = await fetchJson(url);
  return (json.place || []).map(M.normalizeKakaoPlace);
}

async function matchPlace(place) {
  const ovKey = `override:${place.naverId}`;
  const stored = await chrome.storage.local.get(ovKey);
  if (stored[ovKey]) return { status: "matched", place: stored[ovKey], manual: true, candidates: [] };

  const cacheKey = `match:${place.naverId}`;
  const cached = (await chrome.storage.session.get(cacheKey))[cacheKey];
  if (cached && Date.now() - cached.at < MATCH_TTL_MS) return cached.result;

  const all = [];
  let ranked = { best: null, candidates: [] };
  let lastError = null;
  for (const q of M.buildQueries(place)) {
    try {
      all.push(...(await kakaoSearch(q)));
    } catch (e) {
      lastError = e;
      continue;
    }
    ranked = M.rankCandidates(place, all);
    if (ranked.best) break;
  }
  if (!all.length && lastError) throw lastError;

  const result = ranked.best
    ? { status: "matched", place: ranked.best, manual: false, candidates: ranked.candidates.slice(0, 6) }
    : { status: "ambiguous", place: null, candidates: ranked.candidates.slice(0, 6) };
  // Don't remember a "not found" that may only be a network hiccup.
  if (result.status === "matched" || !lastError) {
    await chrome.storage.session.set({ [cacheKey]: { at: Date.now(), result } });
  }
  return result;
}

async function manualSearch(query, place) {
  const raw = await kakaoSearch(query);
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

const handlers = {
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
    .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
  return true;
});
