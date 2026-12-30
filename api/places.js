/*
 * Search relay (Vercel Function): finds the Kakao Map place for a Naver place
 * without the user needing a Kakao API key. Reviews never pass through here.
 *
 *   POST /api/places { place }         -> { status, place, candidates }
 *   POST /api/places { place, query }  -> { candidates }
 *
 * No CORS headers on purpose: only the extension (host permission) may call it.
 * Requests are not logged, so nobody's viewed places are kept.
 */
"use strict";

const M = require("../src/match.js");

const SEARCH_URL = "https://dapi.kakao.com/v2/local/search/keyword.json";
const MAX_CANDIDATES = 10;

const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const coord = (v, min, max) => (typeof v === "number" && v >= min && v <= max ? v : NaN);

/** Keeps only the known fields, bounded, whatever the client sent. */
function cleanPlace(p) {
  p = p && typeof p === "object" ? p : {};
  return {
    name: text(p.name, 80),
    category: text(p.category, 60),
    address: text(p.address, 150),
    roadAddress: text(p.roadAddress, 150),
    phone: text(p.phone, 20),
    lat: coord(p.lat, 32, 40),
    lon: coord(p.lon, 123, 133),
  };
}

async function kakaoSearch(query, near) {
  const res = await fetch(`${SEARCH_URL}?${M.searchParams(query, near)}`, {
    headers: { Authorization: `KakaoAK ${process.env.KAKAO_REST_API_KEY}` },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw Object.assign(new Error(`Kakao HTTP ${res.status}`), {
      // Bad key, disabled API or used-up quota: more queries cannot succeed.
      fatal: [401, 403, 429].includes(res.status) || body?.code === -10,
      kakaoCode: body?.code,
    });
  }
  return ((await res.json()).documents || []).map(M.normalizeKakaoPlace);
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "method not allowed" });
  }
  let body;
  try {
    body = req.body; // Vercel parses JSON lazily and throws on bad input
  } catch {
    return res.status(400).json({ error: "invalid JSON" });
  }
  const place = cleanPlace(body?.place);
  const query = text(body?.query, 80);
  if (!query && !place.name) return res.status(400).json({ error: "place name or query required" });
  if (!process.env.KAKAO_REST_API_KEY) return res.status(503).json({ error: "not configured" });

  try {
    if (query) {
      const { candidates } = M.rankCandidates(place, await kakaoSearch(query));
      return res.status(200).json({ candidates: candidates.slice(0, MAX_CANDIDATES) });
    }
    const { result, complete } = await M.findPlace(place, (q) => kakaoSearch(q, place));
    // The extension remembers "not found", so only say it when every query ran.
    if (result.status !== "matched" && !complete) throw new Error("some queries failed");
    return res.status(200).json(result);
  } catch (e) {
    console.error("search failed:", e.message, e.kakaoCode ?? ""); // never the query
    return res.status(e.fatal ? 503 : 502).json({ error: "search unavailable" });
  }
};
