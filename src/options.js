/* Options page: stores the user's Kakao REST API key. */
"use strict";

const KEY_NAME = "kakaoRestKey";
const $ = (id) => document.getElementById(id);

function show(text, isError = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", isError);
}

async function refresh() {
  const saved = !!(await chrome.storage.local.get(KEY_NAME))[KEY_NAME];
  $("remove").hidden = !saved;
  $("key").placeholder = saved ? "저장된 키가 있어요 (바꾸려면 새 키 입력)" : "REST API 키";
  return saved;
}

$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("save").disabled = true;
  show("카카오에 키를 확인하는 중이에요…");
  try {
    const res = await chrome.runtime.sendMessage({ type: "saveKey", key: $("key").value });
    if (!res?.ok) throw new Error(res?.error || "응답이 없어요");
    $("key").value = "";
    show("저장했어요. 네이버 지도의 카카오 탭에서 바로 쓸 수 있어요.");
  } catch (err) {
    show(`저장하지 못했어요. ${err.message}`, true);
  }
  $("save").disabled = false;
  refresh();
});

$("remove").addEventListener("click", async () => {
  await chrome.storage.local.remove(KEY_NAME);
  show("키를 삭제했어요. 이제 Reviews at Once 서버로 검색해요.");
  refresh();
});

refresh().then((saved) => saved && show("키가 저장되어 있어요."));
