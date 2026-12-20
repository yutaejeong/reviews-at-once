/*
 * Matching a Naver place to a Kakao Map place.
 * Pure functions, shared by the service worker (importScripts) and Node tests (require).
 */
(function (root) {
  "use strict";

  const PUNCT = /[\s()[\]{}<>·.,&\-_'"!?~/\\|+*#@:;`^%$=]+/g;

  function normalizeName(name) {
    return String(name || "")
      .toLowerCase()
      .normalize("NFC")
      .replace(PUNCT, "");
  }

  function bigrams(s) {
    const out = new Map();
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      out.set(g, (out.get(g) || 0) + 1);
    }
    return out;
  }

  /** Name without a trailing branch suffix ("강남점", "합정본점") or bracketed notes. */
  function coreName(name) {
    let s = String(name || "").replace(/\([^)]*\)|\[[^\]]*\]/g, " ").trim();
    const tokens = s.split(/\s+/);
    if (tokens.length > 1 && /(점|지점|본점|호점|직영점)$/.test(tokens[tokens.length - 1])) tokens.pop();
    return tokens.join(" ").trim();
  }

  /**
   * Similarity that forgives a missing/different branch suffix but still
   * prefers the exact branch: every branch of a chain shares the core name.
   */
  function nameSimilarity(a, b) {
    const raw = rawSimilarity(a, b);
    return Math.max(raw, 0.5 * raw + 0.5 * rawSimilarity(coreName(a), coreName(b)));
  }

  /** 0..1 similarity of two place names. */
  function rawSimilarity(a, b) {
    const x = normalizeName(a);
    const y = normalizeName(b);
    if (!x || !y) return 0;
    if (x === y) return 1;
    const [short, long] = x.length <= y.length ? [x, y] : [y, x];
    if (long.includes(short)) return 0.6 + 0.35 * (short.length / long.length);
    if (short.length < 2) return 0;
    const A = bigrams(x);
    const B = bigrams(y);
    let inter = 0;
    for (const [g, n] of A) inter += Math.min(n, B.get(g) || 0);
    const total = x.length - 1 + (y.length - 1);
    return total > 0 ? (2 * inter) / total : 0;
  }

  /** Distance in meters between two WGS84 points. */
  function distanceMeters(lat1, lon1, lat2, lon2) {
    if (![lat1, lon1, lat2, lon2].every((v) => Number.isFinite(v))) return Infinity;
    const R = 6371000;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const s =
      Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }

  function phoneDigits(p) {
    return String(p || "").replace(/\D/g, "");
  }

  /**
   * Numbers that do not identify one location: virtual (safe) numbers differ
   * between services, and 15xx/16xx/18xx numbers are shared by a whole chain.
   */
  function isVirtualPhone(p) {
    const d = phoneDigits(p);
    return !d || d.startsWith("050") || /^1[5-9]\d{6}$/.test(d);
  }

  /** "효원로307번길 61" from a road address, for exact building comparison. */
  function roadKey(address) {
    const m = String(address || "").match(/(\S+(?:로|길))\s*(\d+(?:-\d+)?)/);
    return m ? `${m[1]} ${m[2]}` : "";
  }

  // Kakao lists parking lots, ATMs and entrances as separate places next to the business.
  const AUXILIARY = /(주차장|ATM|출입구|입구|정문|후문|하차장|승차장)$/i;
  function isAuxiliary(cand, place) {
    const label = `${cand.name} ${cand.category}`;
    if (!AUXILIARY.test(String(cand.name).trim()) && !AUXILIARY.test(String(cand.category).trim())) return false;
    const m = label.match(AUXILIARY);
    return !(m && `${place.name} ${place.category || ""}`.includes(m[1]));
  }

  /** Region hints from a Korean address: { dong, sigungu }. */
  function regionHints(address) {
    const tokens = String(address || "").trim().split(/\s+/);
    let dong = "";
    const sigungu = [];
    for (let i = 1; i < tokens.length; i++) {
      const t = tokens[i];
      if (/^\d/.test(t)) break;
      if (/(시|군|구)$/.test(t)) sigungu.push(t);
      else if (!dong && /(동|읍|면|가|리|\d가)$/.test(t)) dong = t;
    }
    return { dong, sigungu: sigungu.join(" "), lastSigungu: sigungu[sigungu.length - 1] || "" };
  }

  /** Search queries to try, most specific first. */
  function buildQueries(place) {
    const name = String(place.name || "").trim();
    const hints = regionHints(place.address || place.roadAddress);
    const roadHints = regionHints(place.roadAddress);
    const core = coreName(name);
    const qs = [];
    const sg = hints.lastSigungu || roadHints.lastSigungu;
    if (name && hints.dong) qs.push(`${name} ${hints.dong}`);
    if (core && core !== name && hints.dong) qs.push(`${core} ${hints.dong}`);
    if (name && sg) qs.push(`${name} ${sg}`);
    if (name) qs.push(name);
    const tokens = name.split(/\s+/);
    if (tokens.length >= 3) qs.push(`${tokens[0]} ${tokens[tokens.length - 1]}`);
    if (!isVirtualPhone(place.phone)) qs.push(place.phone);
    return [...new Set(qs)];
  }

  /** Normalize one entry of the Kakao `map.daum` search response. */
  function normalizeKakaoPlace(p) {
    const cats = [p.cate_name_depth1, p.cate_name_depth2, p.cate_name_depth3, p.cate_name_depth4]
      .filter(Boolean);
    return {
      id: String(p.confirmid || p.id || ""),
      name: p.name || (p.display_name_info && p.display_name_info.dp_name1) || "",
      address: p.address || "",
      roadAddress: p.new_address || "",
      lat: Number(p.lat),
      lon: Number(p.lon),
      tel: p.tel || "",
      category: p.last_cate_name || cats[cats.length - 1] || "",
      rating: Number(p.rating_average) || 0,
      ratingCount: Number(p.rating_count) || 0,
      blogCount: Number(p.reviewCount) || 0,
      img: p.img || "",
    };
  }

  /** Score a Kakao candidate against the Naver place. */
  function scoreCandidate(place, cand) {
    const dist = distanceMeters(place.lat, place.lon, cand.lat, cand.lon);
    const nameSim = nameSimilarity(place.name, cand.name);
    const rawSim = rawSimilarity(place.name, cand.name);
    const phone =
      !isVirtualPhone(place.phone) && phoneDigits(place.phone) === phoneDigits(cand.tel);
    const nk = roadKey(place.roadAddress);
    const sameBuilding = !!nk && nk === roadKey(cand.roadAddress);
    const distScore = Number.isFinite(dist) ? Math.max(0, 40 - dist / 10) : 0;
    const auxiliary = isAuxiliary(cand, place);
    const score = nameSim * 60 + distScore + (phone ? 30 : 0) + (sameBuilding ? 10 : 0) - (auxiliary ? 40 : 0);
    const confident =
      !auxiliary &&
      ((dist <= 150 && nameSim >= 0.5) ||
        (phone && dist <= 500) ||
        (dist <= 40 && nameSim >= 0.34) ||
        (sameBuilding && nameSim >= 0.5 && dist <= 500) ||
        (rawSim >= 0.95 && dist <= 400));
    return {
      ...cand,
      dist: Number.isFinite(dist) ? Math.round(dist) : null,
      nameSim,
      phone,
      sameBuilding,
      score,
      confident,
    };
  }

  /** Rank candidates; returns { best, candidates } where best is null if not confident. */
  function rankCandidates(place, rawCandidates) {
    const seen = new Set();
    const scored = [];
    for (const c of rawCandidates) {
      if (!c || !c.id || seen.has(c.id)) continue;
      seen.add(c.id);
      scored.push(scoreCandidate(place, c));
    }
    scored.sort((a, b) => b.score - a.score);
    let best = scored.find((c) => c.confident) || null;
    // Two branches of the same chain that both look right: let the user pick.
    if (best) {
      const core = normalizeName(coreName(best.name));
      const rival = scored.find(
        (c) => c !== best && c.confident && normalizeName(coreName(c.name)) === core && best.score - c.score < 5
      );
      if (rival) best = null;
    }
    return { best, candidates: scored };
  }

  const api = {
    normalizeName,
    coreName,
    nameSimilarity,
    rawSimilarity,
    roadKey,
    isAuxiliary,
    distanceMeters,
    phoneDigits,
    isVirtualPhone,
    regionHints,
    buildQueries,
    normalizeKakaoPlace,
    scoreCandidate,
    rankCandidates,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RAOMatch = api;
})(typeof self !== "undefined" ? self : this);
