const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../src/match.js");

test("nameSimilarity: identical, spacing and punctuation", () => {
  assert.equal(M.nameSimilarity("카페 도안", "카페도안"), 1);
  assert.equal(M.nameSimilarity("국밥이 끌리네", "국밥이끌리네"), 1);
  assert.ok(M.nameSimilarity("CU 상무지구광장점", "CU상무지구") > 0.6);
});

test("nameSimilarity: branch suffix is ignored", () => {
  assert.equal(M.nameSimilarity("달구막창 강남본점", "달구막창"), 1);
  assert.equal(M.nameSimilarity("쎈스시 강남점", "쎈스시"), 1);
});

test("nameSimilarity: unrelated names score low", () => {
  assert.ok(M.nameSimilarity("강릉휠호텔", "휠모텔") < 0.34);
  assert.equal(M.nameSimilarity("", "abc"), 0);
});

test("coreName strips branch and brackets", () => {
  assert.equal(M.coreName("노반트헤어 합정본점"), "노반트헤어");
  assert.equal(M.coreName("스타벅스 (수원점)"), "스타벅스");
  assert.equal(M.coreName("카페"), "카페");
});

test("regionHints from jibun address", () => {
  assert.deepEqual(M.regionHints("경기 수원시 팔달구 인계동 1118-7"), {
    dong: "인계동",
    sigungu: "수원시 팔달구",
    lastSigungu: "팔달구",
  });
  assert.equal(M.regionHints("서울 종로구 종로1가 1").dong, "종로1가");
  assert.equal(M.regionHints("").dong, "");
});

test("buildQueries: specific first, no virtual phone", () => {
  const qs = M.buildQueries({
    name: "도야집 강남점",
    address: "서울 강남구 역삼동 819-3",
    phone: "0507-1234-5678",
  });
  assert.deepEqual(qs, ["도야집 강남점 역삼동", "도야집 역삼동", "도야집 강남점 강남구", "도야집 강남점"]);
  const withPhone = M.buildQueries({ name: "카페 도안", address: "경기 수원시 팔달구 인계동 1", phone: "070-8884-1204" });
  assert.equal(withPhone[withPhone.length - 1], "070-8884-1204");
});

test("distanceMeters is sane", () => {
  const d = M.distanceMeters(37.2637123, 127.0362099, 37.26370877, 127.03621059);
  assert.ok(d < 5);
  assert.equal(M.distanceMeters(NaN, 1, 2, 3), Infinity);
});

test("rankCandidates picks the nearby same-name place over far branches", () => {
  const place = { name: "스타벅스 수원인계점", lat: 37.2637, lon: 127.0362, phone: "1522-3232" };
  const far = { id: "1", name: "스타벅스 수원인계점", lat: 37.5, lon: 127.0, tel: "1522-3232" };
  const near = { id: "2", name: "스타벅스 수원인계점", lat: 37.26371, lon: 127.03621, tel: "1522-3232" };
  const other = { id: "3", name: "투썸플레이스", lat: 37.26372, lon: 127.03622, tel: "" };
  const { best, candidates } = M.rankCandidates(place, [far, other, near, near]);
  assert.equal(best.id, "2");
  assert.equal(candidates.length, 3);
});

test("rankCandidates: no confident match for a renamed or distant place", () => {
  const place = { name: "강릉휠호텔", lat: 37.7, lon: 128.9 };
  const { best } = M.rankCandidates(place, [{ id: "9", name: "휠모텔", lat: 37.70002, lon: 128.90002 }]);
  assert.equal(best, null);
});

test("normalizeKakaoPlace keeps the full name", () => {
  const p = M.normalizeKakaoPlace({
    confirmid: "1765849305",
    name: "스타벅스 수원역AK R점",
    display_name_info: { dp_name1: "스타벅스" },
    lat: 37.1,
    lon: 127.1,
    rating_average: 4.1,
    rating_count: 55,
    last_cate_name: "커피전문점",
  });
  assert.equal(p.name, "스타벅스 수원역AK R점");
  assert.equal(p.id, "1765849305");
  assert.equal(p.ratingCount, 55);
});
