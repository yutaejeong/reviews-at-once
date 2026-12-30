const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../src/match.js");

test("nameSimilarity: identical, spacing and punctuation", () => {
  assert.equal(M.nameSimilarity("카페 도안", "카페도안"), 1);
  assert.equal(M.nameSimilarity("국밥이 끌리네", "국밥이끌리네"), 1);
  assert.ok(M.nameSimilarity("CU 상무지구광장점", "CU상무지구") > 0.6);
});

test("nameSimilarity: branch suffix is forgiven but the exact branch wins", () => {
  assert.ok(M.nameSimilarity("달구막창 강남본점", "달구막창") > 0.8);
  assert.ok(M.nameSimilarity("쎈스시 강남점", "쎈스시") > 0.8);
  const exact = M.nameSimilarity("스타벅스 타임스퀘어B2점", "스타벅스 타임스퀘어B2점");
  const other = M.nameSimilarity("스타벅스 타임스퀘어B2점", "스타벅스 타임스퀘어2F점");
  assert.equal(exact, 1);
  assert.ok(other < 0.9);
});

test("isVirtualPhone: safe numbers and chain-wide numbers", () => {
  assert.ok(M.isVirtualPhone("0507-1234-5678"));
  assert.ok(M.isVirtualPhone("1522-3232"));
  assert.ok(!M.isVirtualPhone("070-8884-1204"));
  assert.ok(!M.isVirtualPhone("02-123-4567"));
});

test("roadKey compares buildings", () => {
  assert.equal(M.roadKey("경기 수원시 팔달구 효원로307번길 61 3층"), "효원로307번길 61");
  assert.equal(M.roadKey("경기 하남시 미사대로 750"), "미사대로 750");
  assert.equal(M.roadKey(""), "");
});

test("auxiliary Kakao entries (parking, ATM) are never confident", () => {
  const place = { name: "곡성가든", category: "한식", lat: 35.28, lon: 127.29 };
  const { best } = M.rankCandidates(place, [
    { id: "p", name: "곡성가든 주차장", category: "주차장", lat: 35.28005, lon: 127.29005 },
  ]);
  assert.equal(best, null);
  assert.ok(!M.isAuxiliary({ name: "공영주차장", category: "주차장" }, { name: "공영주차장", category: "주차장" }));
});

test("a beach is matched by its exact name, not to the toilet next to it", () => {
  const beach = { name: "제부도해수욕장", address: "경기 화성시 서신면 제부리", roadAddress: "", lat: 37.16, lon: 126.62 };
  const toilet = { id: "t", name: "제부도해수욕장 공중화장실", category: "화장실", lat: 37.1601, lon: 126.62 };
  const same = { id: "b", name: "제부도해수욕장", category: "해수욕장", lat: 37.167, lon: 126.62 };
  assert.equal(M.rankCandidates(beach, [toilet]).best, null);
  assert.equal(M.rankCandidates(beach, [toilet, same]).best.id, "b");
  // A shop with a building address keeps the strict distance limit.
  const shop = { ...beach, roadAddress: "경기 화성시 서신면 해안길 1" };
  assert.equal(M.rankCandidates(shop, [same]).best, null);
});

test("two equally good branches of one chain fall back to the chooser", () => {
  const place = { name: "스타벅스 코엑스점", lat: 37.5115, lon: 127.0595 };
  const { best, candidates } = M.rankCandidates(place, [
    { id: "a", name: "스타벅스 코엑스몰점", lat: 37.5116, lon: 127.0596 },
    { id: "b", name: "스타벅스 코엑스몰2점", lat: 37.5116, lon: 127.0594 },
  ]);
  assert.equal(candidates.length, 2);
  assert.equal(best, null);
});

test("same road address rescues a match a bit farther away", () => {
  const place = { name: "아카이로", roadAddress: "경기 하남시 미사대로 750 1층", lat: 37.56, lon: 127.19 };
  const { best } = M.rankCandidates(place, [
    { id: "k", name: "아카이로 미사점", roadAddress: "경기 하남시 미사대로 750", lat: 37.5614, lon: 127.19 },
  ]);
  assert.equal(best && best.id, "k");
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
  const three = M.buildQueries({ name: "Chai797 Plus 파미에스테이션점", address: "서울 서초구 반포동 19-3" });
  assert.ok(three.includes("Chai797 파미에스테이션점"));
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

test("normalizeKakaoPlace reads an official keyword search document", () => {
  const p = M.normalizeKakaoPlace({
    id: "26338954",
    place_name: "카카오프렌즈 코엑스점",
    category_name: "가정,생활 > 문구,사무용품 > 디자인문구",
    phone: "02-6002-1880",
    address_name: "서울 강남구 삼성동 159",
    road_address_name: "서울 강남구 영동대로 513",
    x: "127.05902969025047",
    y: "37.51207412593136",
  });
  assert.equal(p.id, "26338954");
  assert.equal(p.name, "카카오프렌즈 코엑스점");
  assert.equal(p.category, "디자인문구");
  assert.equal(p.roadAddress, "서울 강남구 영동대로 513");
  assert.ok(Math.abs(p.lat - 37.512) < 0.001 && Math.abs(p.lon - 127.059) < 0.001);
});

test("parseKakaoLink accepts place links only", () => {
  for (const s of [
    "https://place.map.kakao.com/22400284",
    "http://place.map.kakao.com/22400284#review",
    "place.map.kakao.com/m/22400284?openhour=1",
    "https://map.kakao.com/link/map/22400284",
    "https://map.kakao.com/?itemId=22400284",
  ])
    assert.equal(M.parseKakaoLink(s), "22400284", s);
  for (const s of ["", "제부도 카페", "https://map.kakao.com/?q=1", "https://example.com/22400284", "https://place.map.kakao.com.evil.com/1"])
    assert.equal(M.parseKakaoLink(s), "", s);
});
