// Offline check of the Naver -> Kakao matcher against live data.
// Needs KAKAO_REST_API_KEY in the environment.
// Usage: node tools/eval-match.mjs [perQuery=6] ["kind:query" ...]
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const M = require("../src/match.js");

const KEY = process.env.KAKAO_REST_API_KEY;
if (!KEY) {
  console.error("KAKAO_REST_API_KEY 환경 변수에 카카오 REST API 키를 넣어 주세요.");
  process.exit(2);
}

const UA = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
  Referer: "https://map.naver.com/",
};
const per = Number(process.argv[2]) || 6;
const queries = process.argv.slice(3).length
  ? process.argv.slice(3)
  : [
      "restaurant:강남역 맛집",
      "restaurant:부산 서면 국밥",
      "restaurant:스타벅스 수원",
      "restaurant:제주 카페",
      "hospital:강남 치과",
      "hairshop:홍대 미용실",
      "place:서울 공원",
      "place:대전 헬스장",
      "accommodation:강릉 호텔",
      "place:광주 편의점",
    ];

function apollo(html) {
  const m = html.match(/window\.__APOLLO_STATE__\s*=\s*(\{.*?\});\s*window\./s);
  return m ? JSON.parse(m[1]) : null;
}

async function naverList(kind, q) {
  const r = await fetch(`https://pcmap.place.naver.com/${kind}/list?query=${encodeURIComponent(q)}`, { headers: UA });
  const st = apollo(await r.text());
  if (!st) return [];
  return Object.entries(st)
    .filter(([k, v]) => k.startsWith("PlaceListBusinessesItem") || (v && v.__typename && /Summary$/.test(v.__typename) && v.id && v.name))
    .map(([, v]) => v)
    .filter((v) => v.id && v.name)
    .slice(0, per);
}

async function naverPlace(id) {
  const r = await fetch(`https://pcmap.place.naver.com/place/${id}/home`, { headers: UA });
  const st = apollo(await r.text());
  const base = st && st[`PlaceDetailBase:${id}`];
  if (!base) return null;
  return {
    naverId: id,
    name: base.name,
    category: base.category,
    address: base.address,
    roadAddress: base.roadAddress,
    phone: base.phone || base.virtualPhone || "",
    lon: Number(base.coordinate?.x),
    lat: Number(base.coordinate?.y),
  };
}

async function kakaoSearch(q, near) {
  const params = new URLSearchParams({ query: q });
  if (Number.isFinite(near.lat) && Number.isFinite(near.lon)) {
    params.set("x", near.lon);
    params.set("y", near.lat);
    params.set("radius", 2000); // same as src/background.js
  }
  const r = await fetch(`https://dapi.kakao.com/v2/local/search/keyword.json?${params}`, {
    headers: { Authorization: `KakaoAK ${KEY}` },
  });
  if (!r.ok) throw new Error(`Kakao HTTP ${r.status}: ${await r.text()}`);
  return ((await r.json()).documents || []).map(M.normalizeKakaoPlace);
}

async function match(place) {
  const all = [];
  let ranked = { best: null, candidates: [] };
  const tried = [];
  for (const q of M.buildQueries(place)) {
    tried.push(q);
    all.push(...(await kakaoSearch(q, place)));
    ranked = M.rankCandidates(place, all);
    if (ranked.best) break;
  }
  return { ...ranked, tried };
}

let ok = 0, amb = 0, total = 0;
for (const spec of queries) {
  const [kind, q] = spec.includes(":") ? spec.split(/:(.*)/s) : ["place", spec];
  const items = await naverList(kind, q);
  console.log(`\n## ${kind} / ${q} (${items.length})`);
  for (const it of items) {
    const place = await naverPlace(it.id);
    if (!place) { console.log(`  ? ${it.name} (${it.id}) - no detail`); continue; }
    total++;
    const res = await match(place);
    if (res.best) {
      ok++;
      const b = res.best;
      console.log(`  ✓ ${place.name} -> ${b.name} [${b.id}] ${b.dist}m sim=${b.nameSim.toFixed(2)}${b.phone ? " tel" : ""} q=${res.tried.length}`);
    } else {
      amb++;
      const c = res.candidates[0];
      console.log(`  ✗ ${place.name} (${place.address}) top=${c ? `${c.name} ${c.dist}m sim=${c.nameSim.toFixed(2)}` : "none"} tried=${res.tried.join(" | ")}`);
    }
  }
}
console.log(`\nmatched ${ok}/${total}, unmatched ${amb}`);
