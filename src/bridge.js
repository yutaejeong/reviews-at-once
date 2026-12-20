/*
 * Runs in the page's MAIN world so it can read Naver's Apollo cache, which the
 * isolated content script cannot see. Answers `rao:request` with `rao:place`.
 */
(function () {
  "use strict";
  if (window.__raoBridge) return;
  window.__raoBridge = true;

  function placeIdFromPath() {
    const m = location.pathname.match(/^\/[a-z]+\/(\d+)/i);
    return m ? m[1] : null;
  }

  function readPlace() {
    const state = window.__APOLLO_STATE__;
    if (!state || typeof state !== "object") return null;
    const id = placeIdFromPath();
    let base = id && state[`PlaceDetailBase:${id}`];
    if (!base) {
      const key = Object.keys(state).find((k) => k.startsWith("PlaceDetailBase:"));
      base = key && state[key];
    }
    if (!base || !base.name) return null;
    const coord = base.coordinate || {};
    return {
      naverId: String(base.id || id || ""),
      name: base.name,
      category: base.category || "",
      address: base.address || "",
      roadAddress: base.roadAddress || "",
      phone: base.phone || base.virtualPhone || "",
      lon: Number(coord.x),
      lat: Number(coord.y),
      naverScore: base.visitorReviewsScore ?? null,
    };
  }

  document.addEventListener("rao:request", () => {
    let detail = null;
    try {
      detail = readPlace();
    } catch (e) {
      detail = null;
    }
    document.dispatchEvent(new CustomEvent("rao:place", { detail: JSON.stringify(detail) }));
  });
})();
