# Reviews at Once

네이버 지도 장소 상세 화면에 **카카오** 탭을 추가해, 같은 업체의 카카오맵 별점과 후기를 네이버 플레이스 디자인 그대로 보여 주는 크롬 확장 프로그램입니다.

- 네이버 `리뷰` 탭 바로 옆에 `카카오` 탭이 붙습니다(홈 · 소식 · 메뉴 · 리뷰 · **카카오** · 사진 · 정보). 리뷰 탭이 없는 장소는 맨 끝에 붙습니다.
- 카카오맵 평균 별점, 후기 수, "이런 점이 좋았어요"(맛 · 분위기 · 친절 …) 통계를 보여 줍니다.
- 후기 목록: 추천순/최신순 정렬, 사진 후기만 보기, 더보기(페이지네이션), 긴 글 펼치기, 사장님 답글, 사진·동영상 크게 보기.
- 같은 업체를 자동으로 찾지 못하면(또는 같은 체인의 지점 두 곳이 비슷하면) 후보 목록과 카카오맵 검색창을 보여 주고, 고른 장소는 기억합니다.
- 주차장·ATM·출입구처럼 업체 옆에 따로 등록된 카카오 장소는 자동 매칭하지 않습니다.

## 설치

1. 크롬(또는 크로미움 계열 브라우저)에서 `chrome://extensions` 를 엽니다.
2. 오른쪽 위 **개발자 모드**를 켭니다.
3. **압축해제된 확장 프로그램을 로드합니다** → 이 폴더(`reviews-at-once`)를 선택합니다.
4. [네이버 지도](https://map.naver.com)에서 장소를 열고 `카카오` 탭을 누릅니다.

장소 검색은 중계 서버를 거칩니다. 서버 없이 쓰려면 확장 프로그램 옵션에 본인의 카카오 REST API 키를 저장합니다(카카오 디벨로퍼스에서 **카카오맵 > 사용 설정**을 켠 앱의 키).

## 동작 방식

| 파일 | 역할 |
| --- | --- |
| `src/bridge.js` | 페이지(MAIN world)에서 네이버의 Apollo 캐시를 읽어 장소 이름·주소·좌표·전화번호를 넘겨 줍니다. |
| `src/content.js` / `content.css` | `pcmap.place.naver.com` 프레임(지도 안의 `entryIframe`)에 탭과 패널을 그립니다. 네이버 탭 콘텐츠는 숨기기만 하고, 네이버 탭을 누르면 그대로 돌려줍니다. |
| `src/background.js` | 카카오맵 검색과 후기 API를 호출하고, 매칭 결과(세션)와 수동 선택(로컬)을 저장합니다. |
| `api/places.js` | 검색 중계 서버(Vercel Function). 카카오 API 키를 보관하고 장소 검색만 대신합니다. |
| `src/match.js` | 이름 유사도(지점명 제거 포함) + 거리 + 전화번호로 카카오 장소를 고릅니다. |

매칭은 `이름 + 동`, `지점명 뺀 이름 + 동`, `이름 + 구`, `이름`, `전화번호` 순으로 카카오맵을 검색하고, 확신할 만한 후보(예: 150m 이내 + 이름 유사, 전화번호 일치 + 500m 이내)가 나오면 멈춥니다.

사용하는 카카오 엔드포인트(검색은 공식 API, 후기는 공개 웹에서 쓰는 비공식 API라 바뀔 수 있습니다):

- `https://dapi.kakao.com/v2/local/search/keyword.json?query=…&x=…&y=…&radius=2000`
- `https://place.map.kakao.com/places/tab/reviews/kakaomap/{id}?order=RECOMMENDED|LATEST&only_photo_review=…&previous_last_review_id=…`

## 개발

```bash
npm test                      # 매칭 로직 단위 테스트
npm run eval                  # 실제 네이버/카카오 데이터로 매칭 정확도 확인 (KAKAO_REST_API_KEY 필요)
node tools/harness.mjs 1705794653 --shot out.png --actions sort:LATEST,more,photo
```

`tools/harness.mjs` 는 Playwright가 설치한 Chromium(`%LOCALAPPDATA%/ms-playwright`)에 확장을 올려 헤드리스로 탭·패널 상태를 점검합니다. 다른 Chromium을 쓰려면 `--chrome <path>` 또는 `RAO_CHROME` 환경 변수를 지정하세요.

## 검색 중계 서버

Vercel 프로젝트 `reviews-at-once` (https://reviews-at-once.vercel.app) 에 배포합니다. `.vercelignore` 가 `api/` 와 `src/match.js` 만 올립니다.

```bash
vercel deploy --prod                                # api/ 나 src/match.js 를 바꾼 뒤
vercel env add KAKAO_REST_API_KEY production        # 키 교체 후 다시 배포
```

## 출시 (Chrome 웹 스토어)

```bash
npm test                      # 테스트 통과 확인
npm run package               # dist/reviews-at-once-<version>.zip 생성
npm run store-images          # store/ 의 스크린샷·프로모션 타일 다시 그리기
```

- 버전을 올릴 때는 `manifest.json` 의 `version` 을 먼저 바꿉니다.
- 스토어 등록 문안, 권한 사유, 데이터 공개 항목은 [`store/listing.md`](store/listing.md) 에 있습니다.
- 개인정보처리방침은 [`store/privacy-policy.html`](store/privacy-policy.html) 이며, GitHub Pages로 https://yutaejeong.github.io/reviews-at-once/store/privacy-policy.html 에 게시됩니다.
- `npm run store-images` 는 git에 올리지 않는 `store/raw/` 의 원본 캡처(1280×800)를 씁니다. 원본에는 지도 위 개인 위치나 후기 작성자 닉네임이 보일 수 있으니, 스토어 이미지는 장소 패널만 잘라 쓰고 후기 작성자 프로필과 사진은 예시(`store/design/mock/`)로 덮습니다(`store/design/shots.html`).
