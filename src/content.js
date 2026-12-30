/*
 * Adds a "카카오" tab to the Naver place detail panel (pcmap.place.naver.com,
 * the iframe inside map.naver.com) and renders Kakao Map ratings and reviews
 * in Naver's visual language.
 */
(() => {
  "use strict";
  if (window.__raoContent) return;
  window.__raoContent = true;

  const TAB_LABEL = "카카오";
  const DAYS = ["일", "월", "화", "수", "목", "금", "토"];
  // Kakao's one-word strengths, phrased like Naver's "이런 점이 좋았어요" keywords.
  const STRENGTH_PHRASES = {
    맛: "맛있어요",
    가성비: "가성비가 좋아요",
    친절: "친절해요",
    분위기: "분위기가 좋아요",
    주차: "주차하기 편해요",
    청결: "깨끗해요",
    서비스: "서비스가 좋아요",
    시설: "시설이 좋아요",
    전문성: "전문적이에요",
    가격: "가격이 합리적이에요",
    뷰: "뷰가 좋아요",
    품목수: "상품이 다양해요",
    위생: "위생적이에요",
    접근성: "찾아가기 쉬워요",
  };
  const phrase = (name) => STRENGTH_PHRASES[name] || name;
  const STAR_PATH =
    "M5.28.8C5.56.17 6.44.17 6.72.8l1.33 2.89 3.17.37c.67.08.94.91.44 1.37L9.32 7.59l.62 3.13c.14.66-.57 1.17-1.16.84L6 10.01l-2.78 1.55c-.59.33-1.3-.18-1.16-.84l.62-3.13L.34 5.43c-.5-.46-.23-1.29.44-1.37l3.17-.37z";

  /* ---------------------------------------------------------------- state */

  const state = freshState();

  function freshState() {
    return {
      placeKey: placeKeyFromPath(),
      place: null, // Naver place info
      match: null, // { status, place, manual, candidates }
      matchPromise: null,
      active: false,
      view: "reviews", // reviews | chooser
      order: "RECOMMENDED",
      photoOnly: false,
      summary: null, // { score_set, strength_description, restrict }
      reviews: [],
      cursor: null,
      hasNext: false,
      loading: false,
      loadingMore: false,
      error: null,
      token: {}, // identity token: a stale request never matches a newer one
      autoSearched: false,
      expanded: new Set(),
      searchResults: null,
      searchQuery: "",
      searching: false,
      keyIssue: null, // why search is unavailable until the API key is fixed
    };
  }

  function placeKeyFromPath() {
    const m = location.pathname.match(/^\/[a-z]+\/(\d+)/i);
    return m ? m[1] : null;
  }

  /* -------------------------------------------------------------- helpers */

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === "class") el.className = v;
        else if (k === "style") el.style.cssText = v;
        else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
        else if (k === "text") el.textContent = v;
        else el.setAttribute(k, v === true ? "" : v);
      }
    }
    for (const c of children.flat(Infinity)) {
      if (c == null || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  function starIcon(cls = "rao-star") {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 12 12");
    svg.setAttribute("class", cls);
    svg.setAttribute("aria-hidden", "true");
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", STAR_PATH);
    svg.append(p);
    return svg;
  }

  function starBar(score) {
    const pct = Math.max(0, Math.min(100, (Number(score) / 5) * 100));
    const row = () => h("span", { class: "rao-stars-row" }, [0, 1, 2, 3, 4].map(() => starIcon("rao-stars-icon")));
    return h(
      "span",
      { class: "rao-stars", role: "img", "aria-label": `5점 만점에 ${score}점` },
      row(),
      h("span", { class: "rao-stars-fill", style: `width:${pct}%` }, row())
    );
  }

  const https = (url) => String(url || "").replace(/^http:\/\//, "https://");
  // Kakao's resizer only knows its own t1 image store; anything else is used as is.
  const thumb = (url, spec) =>
    !url
      ? ""
      : /^https?:\/\/t1\.kakaocdn\.net\//.test(url)
        ? `https://img1.kakaocdn.net/cthumb/local/${spec}/?fname=${encodeURIComponent(url)}`
        : https(url);
  const isVideo = (p) => p.media_type === "VOD" || p.media_type === "VIDEO";

  /** <img> that falls back from the resized image to the original, then gives up quietly. */
  function kakaoImg(url, spec, attrs = {}) {
    return h("img", {
      src: thumb(url, spec),
      alt: "",
      loading: "lazy",
      referrerpolicy: "no-referrer",
      ...attrs,
      onerror: (e) => {
        const img = e.target;
        const original = https(url);
        if (img.src !== original && !img.dataset.fallback) {
          img.dataset.fallback = "1";
          img.src = original;
        } else if (attrs.removeOnError) {
          img.remove();
        } else {
          img.classList.add("is-broken");
        }
      },
    });
  }

  function num(n) {
    return Number(n || 0).toLocaleString("ko-KR");
  }

  function formatDate(s) {
    const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return "";
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const sameYear = d.getFullYear() === new Date().getFullYear();
    const md = `${d.getMonth() + 1}.${d.getDate()}`;
    return `${sameYear ? "" : String(d.getFullYear()).slice(2) + "."}${md}.${DAYS[d.getDay()]}`;
  }

  function formatDistance(m) {
    if (m == null) return "";
    return m < 1000 ? `${m}m` : `${(m / 1000).toFixed(1)}km`;
  }

  function send(msg) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          const err = chrome.runtime.lastError;
          if (err) return reject(new Error(err.message));
          if (!res) return reject(new Error("응답이 없어요"));
          if (!res.ok) return reject(Object.assign(new Error(res.error), { code: res.code }));
          resolve(res.data);
        });
      } catch (e) {
        reject(new Error("확장 프로그램이 업데이트됐어요. 페이지를 새로고침 해주세요."));
      }
    });
  }

  /* ----------------------------------------------------- Naver place info */

  function requestBridge() {
    return new Promise((resolve) => {
      const onPlace = (e) => {
        document.removeEventListener("rao:place", onPlace);
        try {
          resolve(JSON.parse(e.detail));
        } catch {
          resolve(null);
        }
      };
      document.addEventListener("rao:place", onPlace);
      document.dispatchEvent(new CustomEvent("rao:request"));
      setTimeout(() => {
        document.removeEventListener("rao:place", onPlace);
        resolve(null);
      }, 500);
    });
  }

  function placeFromDom() {
    const name =
      document.querySelector("#_title span")?.textContent?.trim() ||
      document.querySelector('meta[property="og:title"]')?.content?.replace(/\s*[:|-]\s*네이버.*$/, "").trim();
    if (!name) return null;
    return { naverId: state.placeKey, name, address: "", roadAddress: "", phone: "", lat: NaN, lon: NaN };
  }

  async function getPlace() {
    if (state.place) return state.place;
    for (let i = 0; i < 6; i++) {
      const p = await requestBridge();
      if (p && p.name) {
        state.place = { ...p, naverId: p.naverId || state.placeKey };
        return state.place;
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    state.place = placeFromDom();
    return state.place;
  }

  function ensureMatch() {
    if (state.match) return Promise.resolve(state.match);
    if (!state.matchPromise) {
      const key = state.placeKey;
      state.matchPromise = (async () => {
        const place = await getPlace();
        if (!place) throw new Error("네이버 장소 정보를 읽지 못했어요");
        const match = await send({ type: "match", place });
        if (key === state.placeKey) state.match = match;
        return match;
      })().catch((e) => {
        state.matchPromise = null;
        throw e;
      });
    }
    return state.matchPromise;
  }

  /* ----------------------------------------------------------------- tab */

  function findTablist() {
    const lists = [...document.querySelectorAll('[role="tablist"]')];
    return lists.find((l) => l.querySelector('a[role="tab"]') && l.offsetParent !== null) ||
      lists.find((l) => l.querySelector('a[role="tab"]')) || null;
  }

  /** The block that contains the tab bar; tab content follows it as siblings. */
  function findBar(tablist) {
    let el = tablist;
    while (el.parentElement && el.parentElement !== document.body) {
      if (el.nextElementSibling) return el;
      el = el.parentElement;
    }
    return el;
  }

  function ensureTab() {
    const tablist = findTablist();
    if (!tablist) return null;
    let tab = tablist.querySelector(".rao-tab");
    if (tab) {
      // Naver may re-render its tabs; keep ours right after 리뷰.
      const anchor = tabAnchor([...tablist.querySelectorAll('a[role="tab"]:not(.rao-tab)')]);
      if (anchor && anchor.nextElementSibling !== tab) anchor.after(tab);
      // React may rewrite the row's className on re-render.
      const row = tab.parentElement;
      if (row && !row.classList.contains("rao-tight") && row.scrollWidth > row.clientWidth) fitTabs(tab);
      return tab;
    }
    const naverTabs = [...tablist.querySelectorAll('a[role="tab"]')];
    const template = naverTabs.find((t) => t.getAttribute("aria-selected") !== "true") || naverTabs[0];
    if (!template) return null;
    tab = template.cloneNode(true);
    for (const a of [...tab.attributes]) {
      if (a.name.startsWith("data-") || a.name === "id" || a.name === "title") tab.removeAttribute(a.name);
    }
    tab.classList.add("rao-tab");
    tab.setAttribute("href", "#kakao-reviews");
    tab.setAttribute("aria-selected", "false");
    tab.setAttribute("aria-controls", "rao-panel");
    const label = tab.querySelector("span") || tab;
    label.textContent = TAB_LABEL;
    tab.addEventListener("click", onTabClick, true);
    tab.addEventListener("pointerenter", () => ensureMatch().catch(() => {}), { once: true });
    tabAnchor(naverTabs).after(tab);
    fitTabs(tab);
    if (state.active) markTabActive(tab, true);
    return tab;
  }

  /**
   * Our extra tab can push a narrow row (~390px panel) into horizontal
   * scrolling, which hides it under Naver's "next" arrow. When the overflow is
   * small, tighten the tab padding so every tab fits.
   */
  function fitTabs(tab) {
    const row = tab && tab.parentElement;
    if (!row) return;
    row.classList.remove("rao-tight");
    const overflow = row.scrollWidth - row.clientWidth;
    if (overflow <= 0 || overflow > 90) return;
    row.classList.add("rao-tight");
    if (row.scrollWidth - row.clientWidth > 0) row.classList.remove("rao-tight");
  }

  /** Our tab goes right after Naver's 리뷰 tab, or at the end when there is none. */
  function tabAnchor(naverTabs) {
    if (!naverTabs.length) return null;
    const review =
      naverTabs.find((t) => /\/review(?:[/?#]|$)/.test(t.getAttribute("href") || "")) ||
      naverTabs.find((t) => t.textContent.trim() === "리뷰");
    return review || naverTabs[naverTabs.length - 1];
  }

  function markTabActive(tab, on) {
    if (!tab) return;
    tab.setAttribute("aria-selected", on ? "true" : "false");
    tab.classList.toggle("rao-tab--active", on);
    if (on) {
      revealTab(tab);
      guardTabRow(tab);
    }
  }

  /**
   * Naver animates its tab row back to its own selected tab shortly after
   * layout changes. For a moment after activation, re-reveal ours whenever
   * such a scroll settles.
   */
  function guardTabRow(tab) {
    const row = tab.parentElement;
    if (!row) return;
    let timer = null;
    const onScroll = () => {
      clearTimeout(timer);
      timer = setTimeout(() => state.active && revealTab(tab), 160);
    };
    row.addEventListener("scroll", onScroll, { passive: true });
    setTimeout(() => row.removeEventListener("scroll", onScroll), 2500);
  }

  /** The tab row scrolls horizontally when tabs overflow; bring ours into view. */
  function revealTab(tab) {
    const row = tab.parentElement;
    if (!row || row.scrollWidth <= row.clientWidth) return;
    const left = tab.offsetLeft - row.offsetLeft;
    const right = left + tab.offsetWidth;
    if (left < row.scrollLeft || right > row.scrollLeft + row.clientWidth) {
      row.scrollLeft = right - row.clientWidth;
    }
  }

  function onTabClick(e) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    if (!state.active) activate();
  }

  /* -------------------------------------------------------- activation */

  let panel = null;

  function activate() {
    const tablist = findTablist();
    if (!tablist) return;
    state.active = true;
    document.documentElement.classList.add("rao-on");
    // Only one tab should report itself as selected to assistive tech.
    for (const t of tablist.querySelectorAll('[role="tab"][aria-selected="true"]:not(.rao-tab)')) {
      t.setAttribute("aria-selected", "false");
      t.setAttribute("data-rao-was-selected", "");
    }
    markTabActive(ensureTab(), true);
    placePanel();
    render();
    alignPanel();
    requestAnimationFrame(alignPanel); // the sticky bar may un-stick after the first scroll
    if (!state.summary && !state.loading) load();
  }

  function deactivate() {
    if (!state.active) return;
    state.active = false;
    document.documentElement.classList.remove("rao-on");
    for (const el of document.querySelectorAll("[data-rao-hidden]")) el.removeAttribute("data-rao-hidden");
    for (const t of document.querySelectorAll("[data-rao-was-selected]")) {
      t.removeAttribute("data-rao-was-selected");
      t.setAttribute("aria-selected", "true");
    }
    markTabActive(document.querySelector(".rao-tab"), false);
    panel?.remove();
    closeViewer();
  }

  /** If the user had scrolled down, start the panel right below the sticky tab bar. */
  function alignPanel() {
    const tablist = findTablist();
    if (!panel || !tablist || !state.active) return;
    const barBottom = tablist.getBoundingClientRect().bottom;
    const panelTop = panel.getBoundingClientRect().top;
    if (panelTop < barBottom - 1) window.scrollBy({ top: panelTop - barBottom });
  }

  /** Put the panel right after the tab bar and hide Naver's tab content. */
  function placePanel() {
    const tablist = findTablist();
    if (!tablist) return;
    const bar = findBar(tablist);
    if (!panel) panel = h("div", { id: "rao-panel", class: "rao-panel", role: "tabpanel" });
    if (bar.nextElementSibling !== panel) bar.after(panel);
    let sib = panel.nextElementSibling;
    while (sib) {
      if (!sib.hasAttribute("data-rao-hidden")) sib.setAttribute("data-rao-hidden", "");
      sib = sib.nextElementSibling;
    }
  }

  /* -------------------------------------------------------------- data */

  async function load() {
    const token = (state.token = {});
    state.loading = true;
    state.loadingMore = false;
    state.moreError = null;
    state.error = null;
    state.keyIssue = null;
    render();
    try {
      const match = await ensureMatch();
      if (token !== state.token) return;
      if (match.status !== "matched") {
        state.view = "chooser";
        state.loading = false;
        render();
        return;
      }
      state.view = "reviews";
      const data = await send({
        type: "reviews",
        kakaoId: match.place.id,
        order: state.order,
        photoOnly: state.photoOnly,
      });
      if (token !== state.token) return;
      state.summary = data;
      state.reviews = data.reviews || [];
      state.hasNext = !!data.has_next && state.reviews.length > 0;
      state.cursor = state.reviews.length ? state.reviews[state.reviews.length - 1].review_id : null;
    } catch (e) {
      if (token !== state.token) return;
      if (e.code === "KEY") {
        state.keyIssue = e.message;
        state.view = "chooser";
      } else {
        state.error = e.message || String(e);
      }
    }
    state.loading = false;
    render();
  }

  async function loadMore() {
    if (state.loadingMore || !state.hasNext || !state.match?.place) return;
    const token = state.token;
    state.loadingMore = true;
    state.moreError = null;
    render();
    try {
      const data = await send({
        type: "reviews",
        kakaoId: state.match.place.id,
        order: state.order,
        photoOnly: state.photoOnly,
        cursor: state.cursor,
      });
      if (token !== state.token) return; // load() already reset loadingMore
      const seen = new Set(state.reviews.map((r) => r.review_id));
      const fresh = (data.reviews || []).filter((r) => !seen.has(r.review_id));
      state.reviews.push(...fresh);
      state.hasNext = !!data.has_next && fresh.length > 0;
      if (fresh.length) state.cursor = fresh[fresh.length - 1].review_id;
    } catch (e) {
      if (token !== state.token) return;
      state.moreError = e.message || String(e);
    }
    state.loadingMore = false;
    render();
  }

  function setOrder(order) {
    if (state.order === order) return;
    state.order = order;
    state.expanded.clear();
    load();
  }

  function setPhotoOnly(v) {
    state.photoOnly = v;
    state.expanded.clear();
    load();
  }

  async function choose(cand) {
    const place = await getPlace();
    const kakao = { ...cand, confident: true };
    await send({ type: "select", naverId: place?.naverId || state.placeKey, kakao }).catch(() => {});
    state.match = { status: "matched", place: kakao, manual: true, candidates: state.match?.candidates || [] };
    state.matchPromise = Promise.resolve(state.match);
    state.summary = null;
    state.view = "reviews";
    state.searchResults = null;
    load();
  }

  async function resetMatch() {
    const place = await getPlace();
    await send({ type: "reset", naverId: place?.naverId || state.placeKey }).catch(() => {});
    state.match = null;
    state.matchPromise = null;
    state.summary = null;
    state.searchResults = null;
    load();
  }

  async function runSearch(query) {
    query = query.trim();
    if (!query) return;
    const key = state.placeKey;
    state.searchQuery = query;
    state.searching = true;
    render();
    let linked = null;
    let results = null;
    let keyIssue = null;
    try {
      if (/kakao\.com\/|^https?:/i.test(query)) linked = await send({ type: "link", link: query });
      else results = await send({ type: "search", query, place: (await getPlace()) || {} });
    } catch (e) {
      if (e.code === "KEY") keyIssue = e.message;
      else results = { error: e.message };
    }
    if (key !== state.placeKey) return; // the user moved on to another place
    state.searching = false;
    if (linked) {
      state.searchQuery = "";
      return choose(linked);
    }
    state.searchResults = results;
    state.keyIssue = keyIssue;
    render();
  }

  /* ------------------------------------------------------------ render */

  function render() {
    if (!state.active || !panel) return;
    const scrollY = window.scrollY;
    const focusedSearch = document.activeElement?.classList?.contains("rao-search-input");
    panel.replaceChildren(...renderBody());
    if (focusedSearch) {
      const input = panel.querySelector(".rao-search-input");
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }
    window.scrollTo({ top: scrollY });
  }

  function renderBody() {
    if (state.error) return [renderError()];
    if (state.loading && !state.summary) return [renderSkeleton()];
    if (state.view === "chooser" || state.match?.status !== "matched") return [renderChooser()];
    const total = state.summary?.score_set?.review_count ?? 0;
    if (!total) return [renderSummary(), renderNoReviews()];
    return [renderSummary(), renderStrengths(), renderList()].filter(Boolean);
  }

  function card(cls, ...children) {
    return h("section", { class: `rao-card ${cls || ""}` }, ...children);
  }

  function renderSkeleton() {
    return card(
      "rao-skeleton",
      h("div", { class: "rao-sk rao-sk-title" }),
      h("div", { class: "rao-sk rao-sk-line" }),
      h("div", { class: "rao-sk rao-sk-line short" }),
      h("div", { class: "rao-sk rao-sk-block" }),
      h("div", { class: "rao-sr-only", role: "status" }, "카카오맵 후기를 불러오는 중")
    );
  }

  function renderError() {
    return card(
      "rao-empty",
      h("p", { class: "rao-empty-title" }, "카카오맵 후기를 불러오지 못했어요"),
      h("p", { class: "rao-empty-desc" }, state.error),
      h("button", { class: "rao-btn", type: "button", onclick: () => load() }, "다시 시도")
    );
  }

  function kakaoPlaceUrl(id, hash = "review") {
    return `https://place.map.kakao.com/${id}#${hash}`;
  }

  function renderSummary() {
    const kp = state.match.place;
    const set = state.summary?.score_set || {};
    const count = set.review_count ?? kp.ratingCount ?? 0;
    const avg = set.average_score ?? kp.rating ?? 0;
    const restricted = state.summary?.restrict?.review_read?.is_restrict;
    return card(
      "rao-summary",
      h(
        "div",
        { class: "rao-head" },
        h("h2", { class: "rao-title" }, "카카오맵 별점"),
        h(
          "a",
          { class: "rao-ext", href: kakaoPlaceUrl(kp.id), target: "_blank", rel: "noopener noreferrer" },
          "카카오맵에서 보기",
          chevron()
        )
      ),
      count
        ? h(
            "div",
            { class: "rao-score-row" },
            starIcon("rao-star rao-star--lg"),
            h("strong", { class: "rao-score" }, Number(avg).toFixed(1)),
            h("span", { class: "rao-score-max" }, "/5"),
            starBar(avg),
            h("span", { class: "rao-score-count" }, `후기 ${num(count)}개`)
          )
        : h("p", { class: "rao-score-none" }, "아직 카카오맵 별점이 없어요"),
      restricted ? h("p", { class: "rao-note" }, "이 장소는 카카오맵에서 후기 보기가 제한되어 있어요.") : null,
      h(
        "div",
        { class: "rao-matched" },
        h(
          "div",
          { class: "rao-matched-txt" },
          h("span", { class: "rao-matched-label" }, state.match.manual ? "직접 선택한 장소" : "매칭된 장소"),
          h("span", { class: "rao-matched-name" }, kp.name),
          h("span", { class: "rao-matched-addr" }, [kp.category, kp.roadAddress || kp.address].filter(Boolean).join(" · "))
        ),
        h(
          "button",
          {
            class: "rao-link-btn",
            type: "button",
            onclick: () => {
              state.view = "chooser";
              render();
            },
          },
          "다른 장소 선택"
        )
      )
    );
  }

  function renderNoReviews() {
    return card(
      "rao-empty",
      h("p", { class: "rao-empty-title" }, "아직 카카오맵 후기가 없어요"),
      h("p", { class: "rao-empty-desc" }, "카카오맵에서 첫 후기를 남겨 보세요."),
      h(
        "a",
        { class: "rao-ext", href: kakaoPlaceUrl(state.match.place.id), target: "_blank", rel: "noopener noreferrer" },
        "카카오맵에서 보기",
        chevron()
      )
    );
  }

  function renderStrengths() {
    const set = state.summary?.score_set;
    const desc = state.summary?.strength_description || [];
    const counts = (set?.strength_counts || []).filter((c) => c.count > 0);
    if (!counts.length) return null;
    const byId = new Map(desc.map((d) => [d.id, d]));
    const max = Math.max(...counts.map((c) => c.count));
    const sorted = [...counts].sort((a, b) => b.count - a.count);
    return card(
      "rao-strengths",
      h("h2", { class: "rao-title" }, "이런 점이 좋았어요"),
      set.strength_uv ? h("p", { class: "rao-sub" }, checkIcon(), h("b", null, `${num(set.strength_uv)}명`), " 참여") : null,
      h(
        "ul",
        { class: "rao-bars" },
        sorted.map((c) => {
          const d = byId.get(c.id) || { name: `항목 ${c.id}` };
          return h(
            "li",
            { class: `rao-bar ${c.count === max ? "rao-bar--top" : ""}` },
            h("span", { class: "rao-bar-fill", style: `width:${Math.max(8, (c.count / max) * 100)}%` }),
            h(
              "span",
              { class: "rao-bar-label" },
              d.icon_url ? h("img", { class: "rao-bar-icon", src: https(d.icon_url), alt: "" }) : null,
              `"${phrase(d.name)}"`
            ),
            h("span", { class: "rao-bar-count" }, num(c.count))
          );
        })
      )
    );
  }

  function renderList() {
    const set = state.summary?.score_set || {};
    const desc = new Map((state.summary?.strength_description || []).map((d) => [d.id, d]));
    const items = state.reviews;
    const sortBtn = (order, label) =>
      h(
        "button",
        {
          type: "button",
          class: `rao-sort-btn ${state.order === order ? "is-on" : ""}`,
          "aria-pressed": state.order === order ? "true" : "false",
          onclick: () => setOrder(order),
        },
        label
      );
    return card(
      "rao-list",
      h(
        "div",
        { class: "rao-list-head" },
        h(
          "h2",
          { class: "rao-title" },
          state.photoOnly ? "사진 후기 " : "후기 ",
          h("em", null, num((state.photoOnly ? set.photo_count : set.review_count) || 0))
        ),
        h(
          "label",
          { class: "rao-check" },
          h("input", {
            type: "checkbox",
            checked: state.photoOnly,
            onchange: (e) => setPhotoOnly(e.target.checked),
          }),
          h("span", { class: "rao-check-box", "aria-hidden": "true" }),
          "사진 후기만"
        )
      ),
      h("div", { class: "rao-sort" }, sortBtn("RECOMMENDED", "추천순"), sortBtn("LATEST", "최신순")),
      state.loading
        ? h("div", { class: "rao-loading" }, spinner())
        : items.length
          ? h("ul", { class: "rao-items" }, items.map((r) => renderItem(r, desc)))
          : h(
              "div",
              { class: "rao-empty rao-empty--inline" },
              h("p", { class: "rao-empty-title" }, state.photoOnly ? "사진 후기가 아직 없어요" : "아직 카카오맵 후기가 없어요"),
              h(
                "a",
                { class: "rao-ext", href: kakaoPlaceUrl(state.match.place.id), target: "_blank", rel: "noopener noreferrer" },
                "카카오맵에서 확인하기",
                chevron()
              )
            ),
      state.hasNext && !state.loading
        ? h(
            "button",
            { class: "rao-more", type: "button", onclick: loadMore, disabled: state.loadingMore },
            state.loadingMore ? spinner() : ["더보기", chevron("down")]
          )
        : null,
      state.moreError && !state.loadingMore ? h("p", { class: "rao-note" }, state.moreError) : null
    );
  }

  function renderItem(r, desc) {
    const owner = r.meta?.owner || {};
    const photos = (r.photos || []).filter((p) => p.url);
    const text = (r.contents || "").trim();
    const expanded = state.expanded.has(r.review_id);
    const long = text.length > 110 || (text.match(/\n/g) || []).length >= 3;
    const metaParts = [
      owner.review_count != null ? `후기 ${num(owner.review_count)}` : null,
      owner.average_score ? `별점평균 ${owner.average_score}` : null,
      owner.follower_count != null ? `팔로워 ${num(owner.follower_count)}` : null,
    ].filter(Boolean);
    const tags = (r.strength_ids || []).map((id) => desc.get(id)).filter(Boolean);
    const avatar = owner.profile_image_url || owner.image_url;
    const textEl = text
      ? h("p", { class: `rao-text ${long && !expanded ? "is-clamped" : ""}` }, text)
      : null;

    return h(
      "li",
      { class: "rao-item", "data-review-id": r.review_id },
      h(
        "div",
        { class: "rao-prof" },
        h(
          "span",
          { class: "rao-avatar" },
          avatar ? kakaoImg(avatar, "C120x120.q70", { removeOnError: true }) : null
        ),
        h(
          "div",
          { class: "rao-prof-txt" },
          h(
            "div",
            { class: "rao-nick" },
            h("span", { class: "rao-nick-name" }, owner.nickname || "카카오맵 사용자"),
            owner.timeline_level?.now_level ? h("span", { class: "rao-lv" }, `Lv.${owner.timeline_level.now_level}`) : null
          ),
          metaParts.length ? h("div", { class: "rao-meta" }, metaParts.join(" · ")) : null
        )
      ),
      photos.length
        ? h(
            "div",
            { class: `rao-photos ${photos.length === 1 ? "is-single" : ""}` },
            photos.map((p, i) =>
              h(
                "button",
                {
                  type: "button",
                  class: "rao-photo",
                  "aria-label": `후기 ${isVideo(p) ? "동영상" : "사진"} ${i + 1}/${photos.length} 크게 보기`,
                  onclick: () => openViewer(photos, i),
                },
                kakaoImg(p.url, "R0x420.q70"),
                isVideo(p) ? h("span", { class: "rao-play", "aria-hidden": "true" }) : null
              )
            )
          )
        : null,
      h(
        "div",
        { class: "rao-rating" },
        h("span", { class: "rao-sr-only" }, "별점"),
        starIcon("rao-star"),
        h("span", null, String(r.star_rating ?? "-")),
        h("span", { class: "rao-sr-only" }, "점"),
        r.meta?.is_place_owner_pick ? h("span", { class: "rao-badge" }, "사장님 Pick") : null
      ),
      textEl,
      long
        ? h(
            "button",
            {
              type: "button",
              class: "rao-toggle",
              "aria-expanded": expanded ? "true" : "false",
              onclick: (e) => {
                const open = !state.expanded.has(r.review_id);
                if (open) state.expanded.add(r.review_id);
                else state.expanded.delete(r.review_id);
                textEl?.classList.toggle("is-clamped", !open);
                e.currentTarget.textContent = open ? "접기" : "더보기";
                e.currentTarget.setAttribute("aria-expanded", open ? "true" : "false");
              },
            },
            expanded ? "접기" : "더보기"
          )
        : null,
      tags.length
        ? h(
            "div",
            { class: "rao-tags" },
            tags.map((t) =>
              h(
                "span",
                { class: "rao-tag" },
                t.icon_url ? h("img", { src: https(t.icon_url), alt: "" }) : null,
                phrase(t.name)
              )
            )
          )
        : null,
      renderOwnerReply(r.meta?.place_owner_reply),
      h(
        "div",
        { class: "rao-foot" },
        h("span", { class: "rao-like" }, r.meta?.like_count ? `좋아요 ${num(r.meta.like_count)}` : ""),
        h(
          "span",
          { class: "rao-date" },
          h("time", { datetime: (r.registered_at || "").replace(" ", "T") }, formatDate(r.registered_at)),
          r.updated_at && r.updated_at !== r.registered_at ? " · 수정됨" : ""
        )
      )
    );
  }

  function renderOwnerReply(reply) {
    const text = reply && String(reply.content || "").trim();
    if (!text) return null;
    const long = text.length > 90 || (text.match(/\n/g) || []).length >= 2;
    const body = h("p", { class: `rao-reply-text ${long ? "is-clamped" : ""}` }, text);
    return h(
      "div",
      { class: "rao-reply" },
      h(
        "div",
        { class: "rao-reply-head" },
        h("span", { class: "rao-reply-who" }, "사장님"),
        reply.updated_at || reply.registered_at
          ? h("span", { class: "rao-reply-date" }, formatDate(reply.updated_at || reply.registered_at))
          : null
      ),
      body,
      long
        ? h(
            "button",
            {
              type: "button",
              class: "rao-toggle rao-toggle--sm",
              "aria-expanded": "false",
              onclick: (e) => {
                const open = body.classList.toggle("is-clamped") === false;
                e.currentTarget.textContent = open ? "접기" : "더보기";
                e.currentTarget.setAttribute("aria-expanded", open ? "true" : "false");
              },
            },
            "더보기"
          )
        : null
    );
  }

  function renderChooser() {
    const naver = state.place;
    const cur = state.match?.status === "matched" ? state.match.place : null;
    const list = state.searchResults && !state.searchResults.error ? state.searchResults : state.match?.candidates || [];
    if (!list.length && !state.searchResults && !state.searching && !state.autoSearched && !state.keyIssue && naver?.name) {
      // e.g. a remembered manual choice carries no candidates: look them up.
      state.autoSearched = true;
      setTimeout(() => runSearch(naver.name), 0);
    }
    const title = cur ? "다른 장소 선택" : state.keyIssue ? "카카오맵 장소를 연결해 주세요" : "카카오맵에서 같은 장소를 찾지 못했어요";
    const desc = cur
      ? "목록에서 같은 업체를 고르거나, 검색 또는 카카오맵 링크로 연결해 주세요."
      : state.keyIssue
        ? "카카오맵 장소 링크를 붙여 넣으면 후기를 볼 수 있어요. 연결은 이 장소에 기억돼요."
        : `'${naver?.name || "이 장소"}'와 같은 업체를 골라 주세요. 선택은 이 장소에 기억돼요.`;
    const input = h("input", {
      class: "rao-search-input",
      type: "search",
      placeholder: state.keyIssue ? "https://place.map.kakao.com/…" : "장소 이름 또는 카카오맵 링크",
      value: state.searchQuery || (state.keyIssue ? "" : naver?.name) || "",
      "aria-label": "장소 이름 또는 카카오맵 링크",
      onkeydown: (e) => {
        if (e.key === "Enter" && !e.isComposing) {
          e.preventDefault();
          runSearch(e.target.value);
        }
      },
    });
    return card(
      "rao-chooser",
      h("h2", { class: "rao-title" }, title),
      h("p", { class: "rao-sub rao-sub--plain" }, desc),
      state.keyIssue
        ? h(
            "div",
            { class: "rao-key" },
            h("p", { class: "rao-key-txt" }, state.keyIssue),
            h("button", { class: "rao-btn", type: "button", onclick: () => load() }, "다시 시도"),
            " ",
            h(
              "button",
              { class: "rao-btn", type: "button", onclick: () => send({ type: "openOptions" }).catch(() => {}) },
              "API 키 설정"
            )
          )
        : null,
      h(
        "form",
        {
          class: "rao-search",
          onsubmit: (e) => {
            e.preventDefault();
            runSearch(input.value);
          },
        },
        input,
        h("button", { class: "rao-btn rao-btn--primary", type: "submit", disabled: state.searching }, state.searching ? "확인 중" : state.keyIssue ? "연결" : "검색")
      ),
      state.searchResults?.error ? h("p", { class: "rao-note" }, state.searchResults.error) : null,
      list.length
        ? h(
            "ul",
            { class: "rao-cands" },
            list.map((c) =>
              h(
                "li",
                null,
                h(
                  "button",
                  { type: "button", class: `rao-cand ${cur && cur.id === c.id ? "is-current" : ""}`, onclick: () => choose(c) },
                  h(
                    "span",
                    { class: "rao-cand-main" },
                    h("span", { class: "rao-cand-name" }, c.name),
                    h("span", { class: "rao-cand-cat" }, c.category)
                  ),
                  h("span", { class: "rao-cand-addr" }, c.roadAddress || c.address),
                  h(
                    "span",
                    { class: "rao-cand-meta" },
                    // The search API has no ratings, so only the distance is known here.
                    formatDistance(c.dist)
                  )
                )
              )
            )
          )
        : state.keyIssue || state.searching || state.searchResults?.error
          ? null
          : h("p", { class: "rao-note" }, state.searchResults ? "검색 결과가 없어요." : "후보가 없어요. 이름을 바꿔 검색해 보세요."),
      h(
        "div",
        { class: "rao-chooser-foot" },
        cur
          ? h(
              "button",
              {
                class: "rao-link-btn",
                type: "button",
                onclick: () => {
                  state.view = "reviews";
                  state.searchResults = null;
                  render();
                },
              },
              "취소"
            )
          : null,
        state.match?.manual
          ? h("button", { class: "rao-link-btn", type: "button", onclick: resetMatch }, "자동 매칭으로 되돌리기")
          : null
      )
    );
  }

  function chevron(dir = "right") {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 8 12");
    svg.setAttribute("class", `rao-chev rao-chev--${dir}`);
    svg.setAttribute("aria-hidden", "true");
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", "M2,11.4l-1-1.1l4.4-4.5L1,1.4l1-1.1l5.6,5.5L2,11.4z");
    svg.append(p);
    return svg;
  }

  function checkIcon() {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 12 10");
    svg.setAttribute("class", "rao-check-icon");
    svg.setAttribute("aria-hidden", "true");
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", "M1 5.2l3.3 3.3L11 1.6");
    svg.append(p);
    return svg;
  }

  function spinner() {
    return h("span", { class: "rao-spinner", role: "status", "aria-label": "불러오는 중" });
  }

  /* ------------------------------------------------------- photo viewer */

  let viewer = null;

  function openViewer(photos, index) {
    closeViewer();
    let i = index;
    const stage = h("div", { class: "rao-viewer-stage" });
    const counter = h("span", { class: "rao-viewer-count" });
    const show = () => {
      const p = photos[i];
      const media =
        isVideo(p) && p.preview
          ? h("video", {
              class: "rao-viewer-img",
              src: p.preview,
              poster: https(p.url),
              controls: true,
              autoplay: true,
              playsinline: true,
              referrerpolicy: "no-referrer",
            })
          : h("img", { class: "rao-viewer-img", src: https(p.url), alt: "", referrerpolicy: "no-referrer" });
      stage.replaceChildren(media);
      counter.textContent = `${i + 1} / ${photos.length}`;
    };
    const step = (d) => {
      i = (i + d + photos.length) % photos.length;
      show();
    };
    const onKey = (e) => {
      if (e.key === "Escape") closeViewer();
      else if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "ArrowRight") step(1);
    };
    viewer = h(
      "div",
      {
        class: "rao-viewer",
        role: "dialog",
        "aria-modal": "true",
        "aria-label": "후기 사진",
        onclick: (e) => {
          if (e.target === viewer) closeViewer();
        },
      },
      h("button", { class: "rao-viewer-close", type: "button", "aria-label": "닫기", onclick: closeViewer }, "×"),
      photos.length > 1
        ? h("button", { class: "rao-viewer-nav prev", type: "button", "aria-label": "이전 사진", onclick: () => step(-1) }, chevron("left"))
        : null,
      stage,
      photos.length > 1
        ? h("button", { class: "rao-viewer-nav next", type: "button", "aria-label": "다음 사진", onclick: () => step(1) }, chevron())
        : null,
      counter
    );
    viewer._onKey = onKey;
    document.addEventListener("keydown", onKey, true);
    document.body.append(viewer);
    show();
    viewer.querySelector(".rao-viewer-close").focus();
  }

  function closeViewer() {
    if (!viewer) return;
    document.removeEventListener("keydown", viewer._onKey, true);
    viewer.remove();
    viewer = null;
  }

  /* ------------------------------------------------------------ wiring */

  // Leaving our tab: any Naver tab click hands control back to Naver.
  document.addEventListener(
    "click",
    (e) => {
      if (!state.active) return;
      const tab = e.target.closest && e.target.closest('[role="tab"]');
      if (tab && !tab.classList.contains("rao-tab") && tab.closest('[role="tablist"]')) deactivate();
    },
    true
  );

  // A key saved on the options page takes effect without a page reload.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.kakaoRestKey?.newValue && state.active && state.keyIssue) load();
  });

  let lastHref = location.href;
  function checkLocation() {
    if (location.href === lastHref) return;
    const prevPath = new URL(lastHref).pathname;
    lastHref = location.href;
    const key = placeKeyFromPath();
    if (key !== state.placeKey) {
      deactivate();
      panel = null;
      Object.assign(state, freshState());
    } else if (state.active && location.pathname !== prevPath) {
      deactivate();
    }
  }

  let scheduled = false;
  function tick() {
    scheduled = false;
    checkLocation();
    if (!state.placeKey) return;
    ensureTab();
    if (state.active) {
      if (!findTablist()) return;
      placePanel();
    }
  }
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(tick);
  };

  new MutationObserver((records) => {
    for (const r of records) {
      // Ignore mutations we caused inside our own panel/viewer.
      const t = r.target;
      if (t.nodeType === 1 && (t.closest?.("#rao-panel") || t.closest?.(".rao-viewer"))) continue;
      schedule();
      return;
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(checkLocation, 500);
  window.addEventListener("resize", () => fitTabs(document.querySelector(".rao-tab")), { passive: true });
  schedule();
})();
