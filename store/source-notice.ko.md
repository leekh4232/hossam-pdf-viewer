# Hossam PDF Viewer 소스 위치 안내 문구 초안

- 저장소를 공개한 뒤 README, 소개 페이지, 환경 설정 「정보와 라이선스」에 넣을 소스 위치와 라이선스 안내 문구 초안임
- 세 초안은 출시 준비 묶음에서 README, `docs/index.html`, `static/options.html`에 넣음. 저장소 공개 전환은 주인이 따로 승인하고, 공개 전에는 소스 링크가 열리지 않음
- 소스 위치: https://github.com/leekh4232/hossam-pdf-viewer
- 라이선스: GNU AGPL 3.0 이상(SPDX `AGPL-3.0-or-later`). `package.json`의 `license` 값과 같고 전문은 저장소 맨 위 `LICENSE`
- README용은 개조식, 소개 페이지와 환경 설정용은 높임말로 씀
- 스토어 상세 설명에 넣을 문장은 `store/listing.ko.md` 상세 설명의 「[소스 코드와 라이선스]」 묶음에 있음
- 소개 페이지는 2026-12-26에 hossam-main 저장소의 `apps/hossam-pdf-viewer/`로 옮김. 아래의 `docs/index.html`은 그곳의 `index.html`임

## 넣는 까닭

- AGPL 제6조 d: 빌드한 확장을 네트워크 서버에서 받게 하면 그 옆에 대응 소스를 어디서 받는지 분명히 적어야 함(「clear directions next to the object code saying where to find the Corresponding Source」). 스토어 상세 설명의 소스 줄이 이 안내임
- AGPL 제5조 d: 대화형 화면이 있는 작품은 화면마다 「적절한 법적 고지(Appropriate Legal Notices)」를 보여야 함. 확장은 mupdf(AGPL)를 함께 묶은 작품이라 이 조항을 따르는 쪽으로 씀
- AGPL 제0조: 적절한 법적 고지는 저작권 표시, 보증이 없다는 것, 이 라이선스로 다시 배포할 수 있다는 것, 라이선스 전문을 보는 방법의 네 가지임. 환경 설정 초안이 이 넷을 모두 담음
- AGPL 제4조: 받는 사람 모두에게 라이선스 사본을 함께 줌. zip에는 이 확장의 `LICENSE.txt`와 mupdf의 `vendor/mupdf/LICENSE.txt`로 같은 전문이 들어감
- 위 판단은 라이선스 글을 읽고 한 것이고 법률 검토는 거치지 않음

## README

- 지금 README 「## 라이선스」의 첫 줄 「확장 자체의 라이선스는 아직 정하지 않음. 저장소 공개 범위와 함께 정함」을 아래 첫 두 줄로 바꿈
- MuPDF.js와 나눔고딕 두 줄은 그대로 둠

```markdown
## 라이선스

- 이 확장은 GNU Affero General Public License 3.0 이상(`AGPL-3.0-or-later`)으로 배포함. 전문은 [`LICENSE`](LICENSE)
- 소스 코드는 https://github.com/leekh4232/hossam-pdf-viewer 에 있음. 크롬 웹 스토어에서 받은 확장도 같은 라이선스를 따름
- MuPDF.js(`mupdf` 1.28.6): GNU AGPL-3.0-or-later. 빌드하면 `dist/vendor/mupdf/LICENSE.txt`에 전문이 들어감
- 나눔고딕: SIL Open Font License 1.1. 아래 「함께 넣은 글꼴」
```

## 소개 페이지

- `docs/index.html`의 「개인정보」 절 뒤, `</main>` 앞에 새 절로 넣음
- 머리말과 첫 화면에는 이미 GitHub 링크가 있음. 이 절은 라이선스와 소스 위치를 함께 알림

```html
<h2>소스 코드와 라이선스</h2>
<p>Hossam PDF Viewer는 GNU Affero General Public License 3.0 이상(AGPL-3.0-or-later)으로 배포합니다. 소스 코드는 <a href="https://github.com/leekh4232/hossam-pdf-viewer">GitHub 저장소</a>에서 누구나 받으실 수 있고, 라이선스 전문은 저장소의 <a href="https://github.com/leekh4232/hossam-pdf-viewer/blob/main/LICENSE">LICENSE</a> 파일에서 보실 수 있습니다. 크롬 웹 스토어에서 설치한 확장 프로그램도 같은 라이선스를 따릅니다.</p>
<p>함께 넣은 PDF 엔진 MuPDF.js(Artifex Software)는 GNU AGPL 3.0 이상을, 한글 글꼴 나눔고딕(NHN)은 SIL Open Font License 1.1을 따릅니다.</p>
```

## 환경 설정 「정보와 라이선스」

- `static/options.html`의 `sec-about`에서 「버전」 묶음과 「함께 쓰는 부품」 사이에 넣음. 모양 이름(`group-h`, `group`, `lrow`, `btn plain`)은 지금 화면에 있는 것만 씀
- 저작권 표시는 주인 결정(2026-12-19) 「© 2026 이광호」. README와 소개 페이지·개인정보처리방침 꼬리말에도 같게 씀
- 고지 문단은 라이선스 전문 끝 「How to Apply These Terms」의 영어 고지를 옮긴 것임. 법적 효력은 영어 전문에 있음
- 라이선스 링크는 `href="LICENSE.txt"`로 두고, `scripts/build.mjs`가 저장소 맨 위 `LICENSE`를 `dist/LICENSE.txt`로 복사함(출시 준비 묶음에서 정함). 확장 자체의 라이선스 사본이 부품(mupdf) 사본에 기대지 않게 하려는 것임
- 사본 이름에 `.txt`를 붙인 까닭: 크롬은 확장 안 파일 이름에 아는 확장자가 없으면 `application/octet-stream`으로 보내므로, 탭에 글로 보이지 않고 내려받아짐(Chromium `extensions/browser/extension_protocols.cc`의 `AddMimeTypeHeaders`). 같은 까닭으로 mupdf 사본도 `vendor/mupdf/LICENSE.txt`로 바꿈
- 같은 화면의 MuPDF.js 줄도 「GNU AGPL 3.0 이상」으로 고침. mupdf 라이선스가 3.0 이상이라 아래 줄과 표기가 같아짐

```html
<div class="group-h">이 확장 프로그램</div>
<div class="group">
  <div class="lrow"><span class="l">Hossam PDF Viewer<small>© 2026 이광호 · GNU AGPL 3.0 이상</small></span><a class="btn plain" href="LICENSE.txt" target="_blank">라이선스</a></div>
  <div class="lrow"><span class="l">소스 코드<small>github.com/leekh4232/hossam-pdf-viewer</small></span><a class="btn plain" href="https://github.com/leekh4232/hossam-pdf-viewer" target="_blank" rel="noopener">열기</a></div>
</div>
<p>이 프로그램은 자유 소프트웨어입니다. 자유 소프트웨어 재단이 펴낸 GNU Affero General Public License 3판 또는 (원하시면) 그 뒤의 판에 따라 다시 배포하거나 고칠 수 있습니다. 이 프로그램은 쓸모 있기를 바라며 배포하지만, 상품성이나 특정 목적에 맞는다는 묵시적 보증을 포함해 어떤 보증도 하지 않습니다. 자세한 내용은 라이선스 전문을 확인해 주세요.</p>
```
