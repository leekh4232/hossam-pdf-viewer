# Hossam PDF Viewer 설계 문서

- 상태: 3판(2026-12-18). 라이브러리와 주석 저장 방식은 주인이 정했고, 화면 시안(`mockup/index.html`)은 주인이 확정함
- 조사 근거와 출처 주소는 `notes/analysis.md`(저장소에 올리지 않음)
- API 이름과 숫자는 mupdf 1.28.6 패키지의 `dist/mupdf.d.ts`, `dist/mupdf.js`와 공식 문서에서 읽은 그대로임. 실행해 본 것은 없음

## 목적

- PDF를 읽고, 메모하고, 펜으로 판서하는 크롬 확장
- 메모와 판서는 저장한 뒤 다시 열어 고칠 수 있음
- 암호 PDF는 권한에 따라 쓸 수 있는 기능을 세세하게 나눔
- 쪽 추가·삭제와 바깥 PDF 끼워 넣기 같은 쪽 관리를 함
- 디자인은 애플풍. 기능 범주는 PDF Expert를 참고하되 이름, 로고, 아이콘, 화면 배치는 옮기지 않는 독자 제품

## 결정된 것

### 라이브러리

- 주인 결정(2026-12-18): 「mupdf.js 하나로」
- 그리기, 글자 추출·찾기, 목차, 주석, 양식, 암호·권한, 쪽 조립, 저장을 mupdf.js 하나로 함
- 라이선스 AGPL-3.0-or-later(상용 라이선스도 있음). 사실 정리는 「라이선스」 절

### 주석 저장

- 주인 결정(2026-12-18): 「PDF 파일 안에」
- 메모·판서를 PDF 표준 주석으로 파일에 써넣음. 다른 PDF 프로그램에서도 보이고, 다시 열면 이 확장에서 고칠 수 있음
- 저장하기 전의 변경은 브라우저에 임시로 보관함
- 저장하면 원본 파일이 바뀜

### 화면 시안

- 주인 결정(2026-12-18): 「pdf viewer는 시안이 매우 만족스러워. 이대로 구현하고 배포하자.」
- 기능, 화면 배치, 문구는 `mockup/index.html`의 31개 화면(S1~S31)을 따름
- 도구 모음의 모드는 「보기」, 「메모·펜」, 「쪽」 셋임. 메모와 펜 판서를 한 모드로 합친 것은 주인 요청(2026-12-18)

### 펜 필압

- 주인 결정(2026-12-18): 「필압 빼기」
- 필압 없음, 고른 굵기 Ink 주석. 펜·형광펜·서명의 모든 획을 같은 굵기로 그림
- 획 라이브러리(perfect-freehand 등)는 넣지 않음. 라이브러리는 mupdf.js 하나

### 한글 글꼴

- 주인 결정(2026-12-18): 「무료 한글 글꼴을 넣음」
- 나눔고딕 Regular 한 벌을 확장에 넣어 mupdf에 넘기고, 저장하는 PDF에는 글꼴을 넣지 않음
- 까닭과 방식은 「실행 환경」의 「한글 글꼴」, 라이선스는 「라이선스」의 「나눔고딕」

### 문서 문장 형식

- 이 프로젝트의 분석 기록, 설계 문서, 작업 지침은 개조식(끝에 마침표 없음)
- README와 앱 소개 웹 페이지의 문장 형식은 쓰기 전에 주인이 정함(아래 「정해지지 않은 것」)
- README의 글꼴 단락만 개조식(주인 결정 2026-12-18). 8단계에 전체 소개를 쓸 때 다시 정함

## 더할 기능

### 주인 요청

- 뷰어: 한 쪽·연속 스크롤, 확대·쪽 맞춤·폭 맞춤
- 메모: 붙임 메모, 강조·밑줄·취소선, 글 상자
- 펜 판서: 펜·형광펜·지우개, 색·굵기·투명도, 실행 취소
- 저장과 재편집: 저장한 메모·판서를 다시 열어 고침
- 쪽 관리: 빈 쪽 추가, 쪽 삭제
- 끼워 넣기: 작은 쪽 보기에 바깥 PDF를 끌어다 놓아 놓은 자리에 넣음
- 사이드바: 목차, 작은 쪽, 북마크
- 암호와 권한: 열기 암호로 열기, 권한에 따라 기능 제한

### 시안에서 더한 기능

- 문서 안 찾기
- 사이드바 주석 목록 탭(쪽별, 색 필터, 누르면 이동)
- 도형(사각·원·화살표)
- 쪽 회전, 순서 바꾸기, 추출(고른 쪽을 새 PDF로)
- 인쇄
- 읽기 테마(밝게·세피아·어둡게), 두 쪽 보기
- 암호 설정·변경(소유자 권한일 때만, AES-256)
- 손글씨 서명(펜 부품 재사용)
- 양식 채우기
- 최근 문서(빈 화면과 확장 팝업)

### 후순위

- 도장, 목차 편집: 시안에 없어 「구현 순서」에 넣지 않음

## 뺄 기능과 이유

- 두 문서 나란히 보기: 주인이 뺌
- 본문 글·그림 편집, 링크 넣기: PDF 글 편집은 품이 매우 큼
- OCR, 스캔 보정: 무거운 부품과 언어 자료가 필요함
- Word·Excel·PPT·그림 변환, 압축: 뷰어·메모 중심에서 벗어남
- 영구 가림: 잘못 만들면 가린 정보가 파일에 남는 보안 위험. mupdf.js에 `applyRedactions`가 있어도 넣지 않음
- 쪽 번호·머리글·베이츠 번호, 음성 메모, 스티커, 주석 요약 내보내기: 요청 범위 밖
- 번역, AI 질문, 여러 기기 동기화: 요청 범위 밖이고 바깥 서비스가 필요함
- 여러 PDF 한꺼번에 찾기: 확장이 한 번에 한 문서를 여는 구조와 맞지 않음

## 기술 선택

### 구성

- 크롬 확장 Manifest V3, TypeScript, esbuild로 묶음(주인의 다른 확장과 같은 방식)
- PDF 처리: mupdf 1.28.6(npm 패키지 이름 `mupdf`, ESM 전용)
- 펜 획: Pointer Events로 점을 모으고 매끄럽게 하는 처리는 직접 씀
- 저장: File System Access API(제자리 저장), 다른 이름으로 저장은 `showSaveFilePicker`나 내려받기
- 그 밖의 PDF 라이브러리는 넣지 않음

### mupdf.js가 맡는 일

| 일 | API |
| --- | --- |
| 열기 | `Document.openDocument(data, "application/pdf")`, `asPDF()` |
| 그리기 | `Page.toPixmap(matrix, ColorSpace.DeviceRGB, alpha, showExtras)` → `Pixmap.getPixels()`를 캔버스에 그림 |
| 작은 쪽 | 같은 `toPixmap`을 작은 배율로 |
| 글자 선택·복사 | `Page.toStructuredText()` → `StructuredText.highlight(p, q)`, `copy(p, q)`, `snap(p, q, mode)` |
| 찾기 | `Page.search(needle)` → 쪽마다 `Quad[][]` |
| 목차 | 읽기 `loadOutline()`, 고치기 `outlineIterator()`의 `insert`·`update`·`delete` |
| 링크 | `Page.getLinks()`, `resolveLinkDestination()` |
| 쪽 라벨 | `Page.getLabel()` |
| 주석 | `PDFPage.getAnnotations()`, `createAnnotation(type)`, `deleteAnnotation()`, `PDFAnnotation.update()` |
| 양식 | `PDFPage.getWidgets()`, `PDFWidget.setTextValue()`, `setChoiceValue()`, `toggle()` |
| 암호·권한 | `needsPassword()`, `authenticatePassword()`, `hasPermission()`, `getMetaData("encryption")` |
| 쪽 조립 | `addPage`, `insertPage`, `deletePage`, `rearrangePages`, `graftPage`, `newGraftMap()` |
| 실행 취소 | `enableJournal()`, `beginOperation()`·`endOperation()`, `undo()`, `redo()`, `canUndo()` |
| 저장 | `saveToBuffer(options)`, `hasUnsavedChanges()`, `canBeSavedIncrementally()` |

- `toStructuredText()`는 쪽 본문만 읽고 주석과 양식 칸의 글자는 읽지 않음(소스 `util.c`의 `fz_new_stext_page_from_page`가 `fz_run_page_contents`만 부름, 4단계 단위 시험). 그래서 찾기와 글자 선택은 본문 글자만 다룸. 그리기(`Page.run`)는 주석과 양식 칸까지 그림

### 화면 쪽에서 직접 만드는 것

- 글자 층: PDF.js처럼 DOM 글자 층을 만들어 주는 부품이 없음. 선택은 `StructuredText`의 좌표 API로 하고, 선택 영역은 캔버스 위 덧그림 층에 그림
- 주석 편집 층: 주석을 고를 때 테두리·손잡이를 보여 주는 층. 저장 형식은 mupdf.js가 맡음
- 펜 획 매끄럽게: mupdf.js 형식 선언에 획을 매끄럽게 하는 함수는 없음. 점 거르기와 곡선 맞추기를 직접 씀. 필압은 쓰지 않음(위 「펜 필압」)

### 대안(내린 조합)

- PDF.js 6.5.438 + @cantoo/pdf-lib 2.11.1 + perfect-freehand 1.2.3. 모두 MIT·Apache-2.0
- 내린 까닭: 어느 암호가 맞았는지 알 수 없고(PDF.js), 암호를 풀어 읽으면 암호 정보를 지워 다시 걸어야 하고(@cantoo/pdf-lib), 주석 편집과 쪽 조립을 두 라이브러리에 나눠 맞춰야 함

## 실행 환경

### WASM과 CSP

- 크롬 확장 페이지의 기본 CSP는 `script-src 'self'; object-src 'self';`이고, 이때 WebAssembly가 꺼짐(크롬 문서)
- 매니페스트에 `"content_security_policy": { "extension_pages": "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';" }`를 넣어야 함. 이 값이 확장 페이지가 풀 수 있는 최소 정책이고 `'unsafe-eval'`은 넣을 수 없음
- 이 정책은 확장의 페이지와 워커에 함께 적용됨

### 불러오기

- `mupdf.js`는 최상위 `await`로 WASM을 불러오는 ESM 모듈임
- WASM 파일 `mupdf-wasm.wasm`은 `import.meta.url` 기준 상대 경로로 찾음. `globalThis["$libmupdf_wasm_Module"].locateFile`로 바꿀 수 있음
- 확장 패키지 안에 `mupdf.js`, `mupdf-wasm.js`, `mupdf-wasm.wasm`을 같은 폴더로 넣음. esbuild가 이 파일들을 하나로 묶지 않게 따로 복사함(확인 필요: esbuild가 `import.meta.url` 경로를 그대로 두는지)

### Web Worker

- 그리기와 저장은 큰 PDF에서 화면을 멈추게 할 수 있어 mupdf.js를 모듈 워커(`new Worker(url, { type: "module" })`)에서 돌림
- 화면과 워커 사이에는 쪽 번호·배율·주석 변경을 메시지로 주고받고, 그림은 `ImageBitmap`이나 픽셀 배열로 받음
- 패키지에 워커용 도우미는 없음(`mupdf.js`에 Worker 참조 0건). 메시지 형식은 직접 정함
- 공식 예제 `platform/wasm/examples`에 워커를 쓰는 뷰어가 있음(확인 필요: 읽지 않았음)

### 메모리

- `mupdf-wasm.js`의 메모리 확장 상한은 2147483648바이트(2GB)
- 큰 PDF는 보이는 쪽과 그 앞뒤만 그리고, 다 쓴 `Pixmap`·`Page`·`StructuredText`는 `destroy()`로 바로 버림. 가비지 수집만 믿으면 WASM 메모리가 남음
- 저장 메모리 정리용 `emptyStore()`, `shrinkStore(percent)`가 있음

### 크기

- npm 패키지 압축 해제 크기 14,311,321바이트
- 실제로 확장에 넣는 파일: `mupdf-wasm.wasm` 10,416,688바이트, `mupdf.js` 103,250바이트, `mupdf-wasm.js` 28,861바이트(합 약 10.5MB)
- 패키지 안의 `.br` 파일(wasm 3,613,369바이트)은 웹 서버용이라 확장에는 넣지 않음. 크롬 웹 스토어 zip은 압축되므로 내려받기 크기는 더 작음(추정)
- 크롬 웹 스토어 패키지 상한은 2GB(「The maximum supported file size for an extension package is 2GB」)라 크기 제한에는 걸리지 않음
- 한글 글꼴(아래)로 `NanumGothic-Regular.ttf` 2,054,744바이트와 `OFL.txt` 4,534바이트가 더 들어감. 둘을 zip(`-9`)으로 묶으면 693,410바이트

### 한글 글꼴

- mupdf.js 1.28.6 WASM에는 한글 문자표(`UniKS-UTF16-H`, `Adobe-Korea1-UCS2` 등)는 있으나 한글 글꼴은 없음
- 글꼴이 없으면 한글이 든 글 상자와 양식 칸의 외형을 만들지 못함. mupdf는 「cannot create appearance stream」 경고만 남기고 값은 바꿈(소스 `pdf-appearance.c`)
- PDF 안에 넣지 않은 Adobe-Korea1 글꼴을 쓰는 문서도 같은 까닭으로 한글을 그리지 못함(소스 `pdf-font.c`의 `pdf_load_substitute_cjk_font`)
- 넣은 글꼴: 나눔고딕 Regular(`static/fonts/NanumGothic-Regular.ttf`)
- 넘기는 방법: 워커가 시작할 때 글꼴 파일을 읽어 `installLoadFontFunction`에 넘김. mupdf는 CJK 글꼴이 필요할 때 문자 체계(`"KR"`, `"JP"`, `"SC"`, `"TC"`)로 묻고, 받은 글꼴을 붙잡아 계속 씀(소스 `platform/wasm/lib/mupdf.c`, `font.c`의 `fz_new_cjk_font`)
- 네 문자 체계 모두에 나눔고딕을 넘김. 한자, CJK 부호(「」 등), 전각 문자는 글의 언어(`/Lang`)가 한국어가 아니거나 없으면 mupdf가 일본어나 중국어 글꼴로 찾고, 이 글자 하나에 글꼴이 없으면 외형 전체를 만들지 못함(소스 `pdf-appearance.c`의 `add_required_fonts`)
  - 그래서 글꼴을 넣지 않은 일본어·중국어 PDF도 나눔고딕으로 그림. 나눔고딕에 없는 글자는 빠짐(추정)
- PDF에 쓰는 것: 한글이 든 외형은 이름이 `Batang`인 Adobe-Korea1 글꼴(Type0, `UniKS-UTF16-H`)을 가리키고 글꼴 파일은 넣지 않음(소스 `pdf-font-add.c`의 `pdf_add_cjk_font`). 저장한 파일은 글꼴만큼 커지지 않고, 다른 프로그램은 자기 한글 글꼴로 바꿔 그림(추정)
- 글자 폭: mupdf는 한글과 같은 덩어리에 든 빈칸·숫자·문장 부호(문자 체계가 없는 글자)도 한 글자 폭(1em)으로 재고, 그 폭으로 줄을 나눔. 영문은 따로 Helvetica 폭으로 잼(소스 `pdf-appearance.c`의 `next_text_walk`, `break_string`)
  - 덩어리는 줄 첫 글자부터 글 끝까지 보아 처음 나오는 문자 체계로 시작함(소스 `find_initial_script`). 그래서 「3월 모임」의 3도 한글 덩어리임
  - 위 글꼴 항목에는 글자 너비표(`/W`)가 없어 그릴 때도 이 글자들이 모두 1em임. mupdf는 대신 그리는 한글 글꼴을 늘이지 않고 너비표대로 띄움(소스 `pdf-font.c`)
  - 그래서 「마사토 3 : 상토 7」의 빈칸·숫자·쌍점 사이가 넓게 벌어졌음(4단계 화면 확인 2회째에 찍은 화면)
  - 글 상자 크기는 브라우저가 잰 글 폭으로 정하므로, mupdf가 줄을 더 나누면 아랫줄이 상자 밖으로 잘렸음(같은 화면)
- 주인 결정(2026-12-18): 「너비표를 넣음」. 한글 글꼴 항목에 U+0020~U+007E 95자의 너비(`/W`)를 적고, 글 상자는 mupdf 기준으로 넓혀 아랫줄이 잘리지 않게 함. 글꼴은 PDF에 넣지 않음
  - 너비표: 변경 하나를 마칠 때마다 그 쪽 주석과 양식 칸 외형의 글꼴 중 `Batang`·`UniKS-UTF16-H`이고 `/W`가 없는 항목에 `[1 [나눔고딕 너비 95개]]`를 넣음. 이 문자표는 U+0020~U+007E를 글자 번호 1~95로 바꿈(`UniKS-UTF16-H` 원본의 `<0020> <007e> 1`). mupdf는 이 글꼴 항목을 문서마다 하나 만들어 같이 쓰므로 한 번 넣으면 뒤의 외형도 너비표를 씀
  - 양식 칸: 같은 글꼴 항목을 쓰므로 빈칸·숫자 벌어짐이 같이 고쳐짐(5단계 단위 시험)
  - 글 상자 맞춤: mupdf는 줄을 나눌 때 여전히 1em으로 잼. 그래서 엔진이 mupdf의 줄 나눔을 그대로 따라 재어, 새 글 상자는 친 줄이 접히지 않는 폭까지 넓히고, 고친 글 상자와 옮기거나 모서리로 크기를 바꾼 글 상자는 폭을 두고 mupdf가 나눈 줄 수만큼 아래로 늘림. 그래서 상자를 글보다 낮게 줄일 수 없음. 한 단어가 폭보다 길면 그만큼 넓힘. 줄 높이는 1.2em(mupdf와 편집 칸이 같음). 글을 그대로 두고 편집 칸을 닫으면 상자는 그대로이고 실행 취소 단계도 남지 않음. 편집 칸의 글이 상자 아래로 넘칠 때만 글이 같아도 늘림
  - 남는 것: 가운데·오른쪽 맞춤 양식 칸과 칸 나눔(comb) 양식 칸은 mupdf가 1em으로 잰 자리에 글을 놓으므로, 한글과 숫자가 섞이면 글이 왼쪽으로 조금 치우침(소스 `write_variable_text`, `write_comb_string`)
  - 일본어·중국어 글꼴 항목(「」, 한자)은 바꾸지 않음. 「 뒤나 한자 뒤에 오는 숫자는 여전히 1em임
  - mupdf로 만든 다른 PDF에 이미 있는 같은 글꼴 항목도 그 쪽을 고칠 때 너비표가 들어감. 그 글꼴을 이미 그린 뒤라면 문서를 다시 열 때까지 앞의 너비로 그릴 수 있음(추정)

## 여는 길

- 로컬 파일(file://): 주소가 .pdf면 자기 뷰어로 바꿔 엶. 「파일 URL 접근 허용」이 꺼져 있으면 확장 팝업에서 켜는 방법을 안내함. 환경 설정에서 끌 수 있음(처음 값은 켜짐)
- 웹 주소: 기본은 툴바의 확장 아이콘을 눌러 팝업의 「이 탭의 PDF를 뷰어로 열기」로 엶. 넓은 호스트 권한은 기본으로 요청하지 않음
- 웹 PDF 자동 열기: 기본값은 꺼짐. 환경 설정이나 확장 팝업에서 켜면 그 사용자 동작 안에서 선택 호스트 권한(`optional_host_permissions`)을 요청하고, 허락받으면 .pdf 주소를 자동으로 엶. 넓은 호스트 권한은 스토어 심사를 길게 할 수 있음
  - 켜짐 여부는 따로 저장하지 않고 모든 사이트 권한(`http://*/*`, `https://*/*`)을 가졌는지로 정함. 끄면 그 권한을 돌려줌(7단계)
  - 배경 스크립트는 주소 경로가 `.pdf`나 `.PDF`로 끝나는 http·https 문서만 뷰어로 돌림. 주소가 .pdf로 끝나지 않는 PDF(내려받기 주소 등)는 확장 아이콘으로 엶
  - 확장 팝업의 켜기 칸은 파일 URL 접근이 켜져 있을 때만 나옴. 꺼져 있으면 그 자리에 켜는 방법 안내가 나옴(시안 「확장 아이콘을 눌렀을 때」의 두 모습)
- 빈 뷰어: 파일 열기 단추, 끌어다 놓기, 최근 문서 목록

## 암호와 권한

### 암호 판별

- `needsPassword()`가 참이면 암호 입력 창을 띄움
- `authenticatePassword(password)` 반환값(공식 문서 표)

| 값 | 뜻 |
| --- | --- |
| 0 | 실패 |
| 1 | 암호 필요 없음 |
| 2 | 사용자 암호가 맞음 |
| 4 | 소유자 암호가 맞음 |
| 6 | 사용자·소유자 암호가 같고 맞음 |

- 4나 6이면 소유자로 연 것으로 보고 모든 기능을 허용함
- 1이면서 암호화된 파일(빈 사용자 암호)과 2면 권한표를 따름
- 소유자 암호로 권한 풀기: 열린 문서에 `authenticatePassword`를 한 번 더 불러 4나 6이 나오면 모든 기능을 허용함. 풀린 상태는 그 창을 닫을 때까지 유지하고, 파일의 암호와 권한은 바꾸지 않음
- 암호화 방식 표시는 `getMetaData("encryption")`로 읽음. 값의 예: `Standard V5 R6 256-bit AES`, `Standard V4 R4 128-bit AES`, `Standard V2 R3 128-bit RC4`(3단계 시험)

### 권한 조회

- `hasPermission(perm)`에 넣는 값: `"print"`, `"edit"`, `"copy"`, `"annotate"`, `"form"`, `"accessibility"`, `"assemble"`, `"print-hq"`
- 상수 `Document.PERMISSION_EDIT`는 1.28.6 패키지에서 `"eedit"`로 잘못 적혀 있어 권한표에 없는 값이 됨(`mupdf.js` 1622행, 형식 선언 같음). `"edit"` 문자열을 직접 씀
- 공식 문서의 `PERMISSION_COPY` 설명도 값이 `"edit"`로 적혀 있음. 코드는 `"copy"`가 맞음
- 소유자 암호로 인증하면 `hasPermission`이 모두 참을 돌려줌(3단계 시험, 권한을 768로 막은 문서). 뷰어는 그래도 `authenticatePassword` 결과로 먼저 가름

### 권한 대응표

- 사용자 암호나 빈 암호로 연 경우에만 적용함. 소유자로 열었거나 암호가 없는 파일은 모두 허용

| 권한 | 없을 때 막는 것 |
| --- | --- |
| `print`, `print-hq` | 둘 다 없으면 인쇄. `print`만 있으면 쪽을 72dpi 그림으로 만들어 인쇄함(아래 「인쇄」) |
| `copy` | 글자 선택 복사. 찾기와 화면 읽기는 허용 |
| `annotate` | 메모·강조·글 상자·펜·도형·서명의 추가·수정·삭제와 그 저장 |
| `form` | `annotate`가 없어도 `form`이 있으면 양식 입력만 허용 |
| `accessibility` | 막지 않음 |
| `assemble` | 쪽 추가·삭제·회전·순서·끼워 넣기·추출과 목차 편집 |
| `edit` | 이 확장에는 본문 편집이 없어 막을 기능이 거의 없음 |

- 브라우저에 두는 쪽 북마크는 파일을 바꾸지 않아 항상 허용
- 막힌 도구에는 자물쇠를 붙이고, 누르면 까닭만 알림(시안 「권한별로 달라지는 모습」). 문서 위 띠에 까닭을 보여 주고 「권한 보기」로 권한 목록을, 「소유자 암호로 풀기」로 권한 풀기 창을 엶
- `annotate`가 없는 문서는 메모·펜 판서를 막음. `form`이 있으면 양식 채우기만 허용함
- `annotate`와 `form`의 관계는 PDF 권한 비트 6·9를 따른 것. mupdf가 두 값을 비트에서 어떻게 계산하는지는 C 소스를 읽지 않아 확인 필요

## 데이터 형식

### 파일 안 주석

| 기능 | 주석 종류(`createAnnotation`) | 주요 API |
| --- | --- | --- |
| 붙임 메모 | `Text` | `setContents`, `setIcon`, `setIsOpen` |
| 강조·밑줄·취소선 | `Highlight`, `Underline`, `StrikeOut` | `setQuadPoints`(찾기·선택의 `Quad`를 그대로 씀) |
| 글 상자 | `FreeText` | `setContents`, `setDefaultAppearance(font, size, color)`, `setRichContents` |
| 펜·형광펜 | `Ink` | `setInkList`, `setBorderWidth`, `setOpacity` |
| 도형 | `Square`, `Circle`, `Line` | `setRect`, `setLine`, `setLineEndingStyles`, `setInteriorColor` |
| 손글씨 서명 | `Ink` | 펜과 같음(아래 「펜 판서」) |

- 공통: `setColor`, `setAuthor`, `setCreationDate`, `setModificationDate`. 바꾼 뒤 `update()`로 외형 스트림을 다시 만듦
- 형광펜은 `Ink`에 `setOpacity`로 투명도를 줌. 겹침 모드(곱하기)는 외형 스트림을 직접 써야 함(`setAppearance`, 확인 필요). 5단계는 겹침 모드 없이 투명도만 씀
- 필압: 쓰지 않음. 획은 고른 굵기 `Ink` 주석으로 저장하고 외형은 `update()`가 만든 것을 씀
- 우리가 만든 주석은 `getObject()`로 주석 사전을 얻어 자체 키(예: 원본 점 배열)를 `put`으로 넣어 구분함. 다른 프로그램은 모르는 키를 무시함(PDF 규칙, 추정)
- 새 주석에 mupdf가 넣는 것은 종류별 기본값(사각형, 색, 테두리 굵기, 글 상자 글꼴 `Helv` 12)뿐이고 만든 날과 고친 날은 넣지 않음(소스 `pdf-annot.c`의 `pdf_create_annot`). 그래서 만들 때 `setCreationDate`·`setModificationDate`를 부름
- 붙임 메모는 `NoZoom` 깃발이 있어 `Rect` 크기와 상관없이 외형 상자 크기(16pt)로 그려짐(소스 `pdf-annot.c`의 `pdf_annot_display_rect`, 4단계 첫 단위 시험). 그래서 `Rect`도 16pt로 만듦

### 이미 있는 주석 고치기

- 열 때 쪽마다 `getAnnotations()`로 모든 주석을 읽음. 다른 프로그램이 만든 주석도 같은 `PDFAnnotation` 객체로 나옴
- 종류별로 `hasInkList()`, `hasQuadPoints()`, `hasRect()` 같은 함수로 고칠 수 있는 속성을 가려 편집 손잡이를 보여 줌
  - 4단계: 글자 위 표시(`hasQuadPoints`)는 옮기지 않고, 붙임 메모(`hasIcon`)는 옮기기만 하고, 그 밖은 네 귀퉁이 손잡이로 크기도 바꿈
  - 5단계: 선이 있는 주석(`Ink`, `Square`, `Circle`, `Line`, `Polygon`, `PolyLine`)은 굵기도 바꾸고, `Ink`는 지우개로 지움. 다른 프로그램이 만든 것도 같음(아래 「펜 판서」)
  - 고치는 종류: `Text`, `FreeText`, `Highlight`, `Underline`, `StrikeOut`, `Squiggly`, `Square`, `Circle`, `Line`, `Ink`, `Polygon`, `PolyLine`
- 이 확장이 모르는 종류(파일 첨부, 소리 등)는 보이기만 하고 고치지 않음
- `getFlags()`의 `IS_READ_ONLY`, `IS_LOCKED`, `IS_LOCKED_CONTENTS`가 켜진 주석은 고치지 않음
- 고친 뒤 `update()`를 부르면 원래 프로그램이 만든 외형이 mupdf가 만든 외형으로 바뀜(공식 문서 「Update the appearance stream」)

### 저장 전 변경의 임시 보관

- 실행 취소는 mupdf의 저널(`enableJournal`, `beginOperation(name)`/`endOperation()`, `undo`/`redo`)로 함. `getJournal()`이 단계 이름 목록을 줌
  - 변경 하나가 단계 하나이고 이름은 「바꾼 종류 쪽 번호」(예: `mark 3`)임. 실행 취소·다시 실행 뒤 그 이름에서 쪽 번호를 읽어 그 쪽만 다시 그림
  - 저널 동작(소스 `pdf-object.c`): 작업 안에서 연 작업은 바깥 작업 하나로 합쳐짐, 아무것도 바꾸지 않은 작업은 단계를 남기지 않음, 실행 취소 뒤에 새 작업을 하면 다시 실행할 단계가 사라짐, 저널을 켠 문서를 작업 밖에서 고치면 오류(「Can't add a journal fragment absent an operation」)
  - 저장할 변경이 있는지는 아래 「저장 흐름」의 기준(저장한 때의 저널 위치)으로 가림
- 브라우저가 닫혀도 남기려고, 마지막 변경 10초 뒤와 창이 가려질 때(`visibilitychange`) 문서를 저장 때와 같은 방식(사본에 전체 저장, 아래 「저장 흐름」)으로 저장해 IndexedDB `drafts`에 넣음(7단계)
  - 열린 문서에 `saveToBuffer("incremental")`를 부르면 그 뒤의 실행 취소가 저장 전 단계를 되돌리지 못해(6단계 단위 시험) 처음 설계의 증분 저장은 쓰지 않음
  - 열 때 받은 파일 바이트의 SHA-256(지문)을 열쇠로 둠. 문서마다 마지막 보관본 하나만 남음
  - 저장하거나 변경을 모두 되돌리면 지우고, 「저장하지 않고 닫기」도 지움
  - 환경 설정에서 끌 수 있음(처음 값은 켜짐). 끄면 새로 보관하지 않고, 이미 있는 보관본은 저장하거나 버릴 때까지 남음
- 되살리기: 같은 지문의 파일을 열면 「저장하지 않은 변경이 남아 있습니다」 창에서 되살리기·버리기·취소를 고름(시안에 없는 창, 「저장하지 않은 변경」 창의 모양을 따름)
  - 되살리면 보관본을 열고, 원래 파일 바이트는 다음 저장의 바탕으로 작업자에 둠. 열자마자 저장할 변경이 있는 상태임
  - 되살린 문서에는 실행 취소 기록이 없음. 보관본에는 저널이 들어가지 않고, 저널을 파일에 함께 저장하는 `saveJournal` 계열 API는 이 패키지 형식 선언에 없음
  - 보관하기 전에 「암호와 권한」으로 정해 둔 새 암호는 되살아나지 않음
- 임시 보관본은 원본과 같은 암호로 암호화된 상태임(`encrypt=keep`). 암호 문자열 자체는 보관하지 않음
- 남는 것: 탭을 닫기 직전 10초 안의 변경은 보관되지 않을 수 있음. 창이 가려질 때 보관을 시작해도 탭이 먼저 사라지면 끝나지 않음(확인하지 않음)

### 브라우저 저장소(IndexedDB)

- 데이터베이스 `hpv` 3판. 1판은 최근 문서(`recent`)만, 2판은 저장한 서명(`signatures`, 5단계)을 더했고, 3판으로 열 때 아래 셋을 더함(7단계)
- `recent`: 최근 문서 목록과 파일 핸들. 핸들은 다음에 열거나 제자리 저장할 때 다시 허락받음
- `signatures`: 저장한 서명
- `drafts`: 저장하지 않은 변경의 임시 보관본(파일 지문이 열쇠)
- `bookmarks`: 사용자 쪽 북마크(파일 지문이 열쇠)
- `settings`: 환경 설정 값(항목 이름이 열쇠). 펜 색·굵기 같은 도구 값도 여기 둠
- 모두 이 브라우저에만 있고 PDF 파일에는 들어가지 않음. 북마크와 임시 보관본은 환경 설정 「북마크와 보관 자료」에서 문서별로 지움

## 펜 판서

- 화면은 S8(펜·형광펜·지우개), S9(이미 있는 판서 고치기), S25(손글씨 서명)를 따름

### 도구

- 펜·형광펜·지우개는 「메모·펜」 띠의 도구임. 처음 누르면 도구만 고르고, 고른 도구를 다시 누르면 굵기·투명도 카드(S8)가 열림
- 처음 값: 펜 빨강 2pt 100%, 형광펜 초록 12pt 35%, 지우개 12pt. 굵기 범위는 펜 0.5~8pt, 형광펜 4~24pt, 지우개 4~40pt
- 띠의 밀대와 카드의 밀대는 같은 값을 바꿈. 지우개는 색과 투명도가 없어 띠의 색 칸과 투명도 밀대를 숨김
- 바꾼 값은 다른 문서를 열어도 남음. 환경 설정 「도구의 색과 굵기 기억하기」(처음 값은 켜짐)가 켜져 있으면 바꾼 지 0.5초 뒤 브라우저에 남겨 다음에 뷰어를 열 때도 씀. 꺼져 있으면 뷰어를 닫을 때 처음 값으로 돌아감. 「되돌리기」는 남긴 값을 지움(7단계)

### 획

- Pointer Events로 점을 모으고 `getCoalescedEvents()`로 사이 점도 받음
- 매끄럽게(`src/shared/ink.ts`): 손떨림 폭(화면 1.5px)보다 가까운 점을 거르고, 모서리 깎기(Chaikin) 2번, 직선에 가까운 점 줄이기(Ramer-Douglas-Peucker), 좌표를 0.01pt로 반올림
- 움직이지 않은 누름은 같은 점 둘로 된 점 하나를 남김. mupdf는 점 하나짜리 획은 그리지 않음
- 고른 굵기 `Ink` 하나에 획 여러 개를 담고 외형은 mupdf `update()`가 만듦. 둥근 끝이고, 모든 획을 한 번에 그어 형광펜 획이 겹쳐도 더 진해지지 않음
- 이어 그리기: 같은 쪽에 같은 도구·색·굵기·투명도로 그은 다음 획은 앞 획이 만든 판서에 붙음. 사이에 다른 변경이나 실행 취소가 있으면 새 판서가 됨. 실행 취소는 획마다 한 단계

### 지우개

- 「획 전체」(처음 값)는 닿은 획을 통째로 지우고, 「지나간 부분만」은 지나간 자리만 잘라 내어 획을 나눔
- 닿음 판정 거리는 지우개 반지름에 선 굵기 절반을 더한 값. 판서의 획이 다 지워지면 판서 주석을 지움
- 고칠 수 있는 `Ink`(잠기지 않고 보이는 것)만 지움. 다른 프로그램이 그린 판서도 지움

### 고르기와 굵기(S9)

- 펜 도구는 주석 위에도 그리므로 판서를 고를 때는 다른 도구로 바꿔 누름(시안과 다름: 시안은 펜 도구 중에 고르는 모습으로 보임)
- 고른 판서의 띠에 「획 N개」, 색, 굵기 단추가 나옴. 굵기 카드는 판서 전체의 굵기를 바꿈. 사각형·원·선도 같은 굵기 단추를 씀
- 판서는 4단계 도형처럼 옮기고 네 귀퉁이로 늘림. 누를 자리는 판서를 둘러싼 네모 전체임

### 손글씨 서명(S25)

- 띠의 서명 단추로 「서명 만들기」 창을 열어 칸에 그림. 「저장하고 넣기」는 서명을 브라우저(IndexedDB)에 저장하고 문서에 넣음
- 넣는 자리는 보이는 쪽의 가운데임. 검정, 150×50pt 안에 들게 줄이되 키우지는 않음. 넣은 서명은 골라진 채로 나와 바로 끌어 옮김
- 저장한 서명은 창 아래에 작은 그림으로 나옴. 누르면 넣고 ×로 지움. 시안에 없는 화면이라 시안의 어조를 따름
- 서명도 펜과 같은 고른 굵기 `Ink`임. 전자 서명(인증서 서명)은 아님

## 쪽 관리

- 「쪽」 모드(시안 S10~S12)는 문서 자리를 작은 쪽 격자로 덮음. 사이드바는 닫히고, 모드를 나가면 전처럼 돌아옴
- 쪽을 누르면 그 쪽만, ⌘·Ctrl과 누르면 하나씩 더하거나 빼고, Shift와 누르면 사이의 쪽을 모두 고름. 고른 쪽을 회전·추출·삭제하거나 끌어서 옮김
- 빈 쪽과 다른 PDF의 쪽은 고른 쪽 뒤(고른 쪽이 없으면 맨 끝)나 PDF를 놓은 자리에 들어감
- 쪽 변경 하나가 저널의 한 단계라 메모와 같은 실행 취소·다시 실행으로 되돌림. 단계 이름이 `pages`로 시작하면 되돌린 뒤 모든 쪽을 다시 읽음
- 모든 쪽 변경과 추출은 `assemble` 권한이 있어야 함(「권한 대응표」)

### 구현

- 빈 쪽 추가: `addPage(mediabox, 0, {}, "")`로 앞 쪽 크기(맨 앞이면 뒤 쪽 크기)의 쪽 객체를 만들고 `insertPage(at, obj)`로 쪽 트리에 넣음. `addPage`만으로는 쪽 트리에 들어가지 않음(공식 문서)
- 쪽 삭제: 뒤 번호부터 `deletePage(index)`. 모든 쪽을 지우는 것은 막음
- 쪽 회전: `findPage(index)`로 얻은 쪽 객체의 `/Rotate`(쪽 트리에서 물려받은 값 포함)에 90을 더해 `put`(전용 함수는 없음)
- 순서 바꾸기: 옮길 쪽이 쪽 트리 부모에게서 물려받던 `Resources`·`MediaBox`·`CropBox`·`Rotate`를 쪽 객체에 써 둔 뒤 `deletePage`로 빼고 `insertPage`로 다시 넣음. 제자리로 옮기면 단계를 만들지 않음
- 다른 PDF 끼워 넣기: 바깥 파일을 `Document.openDocument`로 열고 `newGraftMap()`의 `graftPage(to, srcDoc, srcPage)`로 모든 쪽을 넣음. 공용 자원은 한 번만 복사됨
- 추출: 열린 문서는 저장하지 않음. 열 때 받은 파일을 다시 열어 사본을 만들고, 열린 문서의 문서 사전(`Root`)을 `graftObject`로 사본에 옮겨 심어 사본의 문서 사전으로 삼음. 그다음 `rearrangePages(pages)`로 고른 쪽만 남기고 `garbage,encrypt=keep`으로 저장함. 사본에는 원래 파일의 암호 사전과 ID가 그대로라 암호와 권한이 유지됨
  - 열린 문서를 `saveToBuffer`로 저장하면 그 뒤의 실행 취소가 저장 전 단계를 되돌리지 못함(6단계 단위 시험 1회차). 그래서 7단계 저장도 같은 사본 방식으로 함(「저장 흐름」)
  - 열 때 받은 파일의 바이트는 문서가 열려 있는 동안 작업자에 둠
- `rearrangePages`는 문서 사전을 `Type`·`Pages`·`Outlines`·`OCProperties`·`Names/Dests`만 남겨 새로 만들고, 빠지는 쪽으로 가는 목차 항목과 링크를 지움. mupdf.js는 구조 트리를 버리는 설정(`PDF_CLEAN_STRUCTURE_DROP`)으로 부름(GitHub mupdf master 원본 `pdf-clean-file.c`·`platform/wasm/lib/mupdf.c`, 2026-12-18 확인. 1.28.6 원본과 같은지는 확인하지 않음)
- 그래서 열린 문서에는 `rearrangePages`를 쓰지 않음. 쪽 하나만 지워도 양식 목록(`AcroForm`)·쪽 라벨·메타데이터가 함께 사라지기 때문임
- 쪽을 바꾼 뒤와 쪽 단계를 되돌린 뒤에는 `setPageTreeCache(false)`·`setPageTreeCache(true)`로 쪽 트리 캐시를 새로 만듦. 되돌리기가 이 캐시를 버리는지 확인하지 못해서임

### 바깥 PDF와 추출의 암호

- 주인 결정(2026-12-18): 글 복사를 막아 둔 바깥 PDF는 넣지 않고 까닭을 알림. 그 파일의 소유자 암호를 넣으면 넣음
  - 열기 암호가 걸린 바깥 PDF는 먼저 열기 암호를 묻고, 열었는데 글 복사가 막혀 있으면 소유자 암호를 물음
  - 손상됐거나 PDF가 아닌 파일은 넣을 수 없다고 알림
- 주인 결정(2026-12-18): 암호가 걸린 문서에서 추출한 PDF는 원래 문서의 암호와 권한을 그대로 두고(`encrypt=keep`), 고른 쪽만 남기며 나머지 쪽 내용은 파일에서 뺌
- 처음 설계는 새 `PDFDocument()`에 고른 쪽을 `graftPage`로 옮겨 저장하는 것이었음. 새 문서로는 원래 암호와 권한이 옮겨지지 않아 위 「추출」 방식으로 바꿈

### 목차와 지운 쪽

- 지우는 쪽으로 가던 목차 항목과 남는 쪽의 링크는 같은 지우기 단계 안에서 목적지(`Dest`·`A`)를 지움. 항목과 링크는 남되 눌러도 아무 데도 가지 않고, 실행 취소하면 목적지가 돌아옴(6단계 시험)
  - 그대로 두면 mupdf가 쪽이 없는 목적지를 1쪽으로 풀어서 1쪽으로 감(6단계 단위 시험 1회차)
  - 이름으로 가는 목적지는 지우기 전에 mupdf로 쪽을 찾아 판단함. 시험은 쪽 객체를 바로 가리키는 목적지로만 함
- 지운 쪽의 PDF 객체는 `garbage` 옵션 없이 저장하면 파일에 남아 포렌식 도구로 되살릴 수 있음(공식 문서). 쪽을 지운 뒤 저장할 때는 `garbage`를 붙여 전체 저장함
- 이름 붙은 목적지 목록은 열린 문서에서는 고치지 않음. 이 목록이 지운 쪽 객체를 가리키는 동안은 `garbage`로 저장해도 그 쪽 내용이 파일에 남을 수 있음
- 그래서 저장할 사본에서 문서에 없는 쪽을 가리키는 이름 붙은 목적지를 지움. PDF 1.1의 `Root/Dests` 사전과 `Root/Names/Dests` 이름 나무를 모두 봄. 열린 문서는 그대로라 실행 취소와 상관없음(7단계)
- 추출본에는 빠진 쪽의 내용이 파일에 남지 않음(6단계 시험)
- 추출본의 문서 사전에는 양식 목록·쪽 라벨·메타데이터·구조 트리가 들어가지 않음(위 `rearrangePages` 원본 확인, 시험은 하지 않음)

### 끌어 놓기

- 바깥 PDF를 끄는 동안에는 브라우저가 파일 이름과 내용을 알려 주지 않아 「N쪽 뒤에 넣습니다」만 보여 줌. 시안 S11의 파일 이름과 쪽 수는 놓은 뒤 알림에 나옴
- 「쪽」 모드 안에 놓은 파일은 문서를 바꾸지 않고 끼워 넣음. 모드 밖(도구 모음 등)에 놓으면 지금처럼 그 파일을 엶
- 파일 여러 개를 한 번에 놓으면 넣지 않고 하나씩 넣어 달라고 알림

## 저장

### 저장 옵션(PDF Write Options)

- `saveToBuffer(options)`는 `"incremental,garbage"` 같은 쉼표 구분 문자열을 받음
- 암호 관련 옵션(공식 문서 그대로)
  - `encrypt=none|keep|rc4-40|rc4-128|aes-128|aes-256`: 기본 `keep`
  - `permissions=NUMBER`: 암호를 걸 때 줄 권한
  - `user-password=PASSWORD`, `owner-password=PASSWORD`
- 그 밖: `incremental`(증분 저장), `garbage`·`garbage=compact`·`garbage=deduplicate`, `compress`, `appearance=yes|all`, `regenerate-id`(기본 yes)

### 암호가 걸린 파일을 다시 저장할 때

| 경우 | 옵션 | 결과 |
| --- | --- | --- |
| 유지 | `encrypt=keep`(기본) | 원래 암호화 사전을 그대로 씀. 사용자 암호(빈 암호 포함)만 알고 열었어도 사용자 암호, 소유자 암호, 권한이 그대로 남음(3단계 시험) |
| 주석만 고침 | `incremental` | 원래 바이트 뒤에 바뀐 객체만 덧붙임. 지운 쪽이 있거나 수리된 파일이면 `canBeSavedIncrementally()`가 거짓 |
| 변경 | `encrypt=aes-256,user-password=…,owner-password=…,permissions=N` | 새 암호와 권한으로 다시 걺 |
| 풀림 | `encrypt=none` | 암호 없는 파일이 됨 |

- 다른 이름으로 저장 창의 「암호와 권한」 칸에서 고름. 첫 칸은 다음 저장이 어차피 할 일임(7단계)
  - 보통은 「원래대로 유지」(`encrypt=keep`)
  - 아래 「암호 설정」으로 새 암호를 정해 두었으면 「정한 새 암호 걸기」, 암호 없애기를 정해 두었으면 「암호 없애기」
- 소유자로 열었거나 암호 없는 파일이면 「원래대로 유지」(새로 정해 둔 것이 있을 때), 「새 암호 걸기…」(「암호와 권한」 창을 열었다가 돌아옴), 「암호 없애기」(암호 걸린 파일일 때)를 더 보여 줌. 새로 거는 암호는 AES-256(시안 「암호 설정·변경」)
- 사용자 암호(빈 암호 포함)로 연 암호 파일은 문서 권한 안에서 저장을 허용하고(시안 「권한별로 달라지는 모습」) 「원래대로 유지」만 보여 줌
- 7단계 저장은 증분 저장을 쓰지 않음(아래 「저장 흐름」)
- 3단계 시험에서 저장한 파일에 원래 암호와 권한이 그대로 남는 것을 확인해 이 저장을 켬
  - 시험한 경우: AES-256·AES-128·RC4-128에 열기 암호가 있는 문서, AES-256에 열기 암호가 없는 문서. 저마다 전체 저장과 증분 저장
  - 확인한 것: 다시 연 파일의 암호화 사전이 같음, 같은 사용자 암호로 열림, 소유자 암호도 맞음, 막힌 권한이 같음, 글을 읽을 수 있음, 넣은 메모가 남음. 증분 저장은 원래 바이트를 그대로 둠
- `permissions=NUMBER`는 PDF 권한 비트를 더한 값을 받음(인쇄 4, 내용 수정 8, 복사 16, 주석 32, 양식 256, 접근성 512, 쪽 조립 1024, 고품질 인쇄 2048). 768(양식 256 + 접근성 512)을 주면 `/P`가 -3136(0xFFFFF3C0)으로 써지고 나머지 예약 비트는 mupdf가 채움(3단계 시험)

### 암호 설정

- 「더 보기」 메뉴의 「암호와 권한…」이나 다른 이름으로 저장의 「새 암호 걸기…」로 「암호와 권한」 창(시안 「암호 설정·변경」)을 엶
- 암호 걸린 파일은 소유자만 바꿈. 소유자로 열지 않았으면 창 대신 「소유자 암호로 풀기」를 안내함. 암호 없는 파일은 누구나 암호를 걺
- 열기 암호는 비우면 누구나 엶. 소유자 암호는 꼭 넣고 열기 암호와 달라야 함
  - 빈 소유자 암호는 누구나 제한을 풀 수 있게 하고, 두 암호가 같으면 연 사람이 늘 소유자가 됨(「암호 판별」 표의 6)
- 두 암호에 쉼표(,)를 쓸 수 없음. 저장 옵션이 쉼표로 나뉘고, 옵션 문자열에 쉼표를 넣는 방법은 찾지 못함
- 허용할 기능: 인쇄(고품질·저해상도·안 됨), 글·그림 복사, 메모·주석 달기, 양식 채우기, 쪽 추가·삭제·회전, 내용 수정. 접근성(화면 읽기, 512)은 늘 허용함
  - 처음 값: 암호 없는 파일은 고품질 인쇄·메모·양식 채우기만 켬(시안 그대로). 암호 걸린 파일은 지금 권한이나 새로 정해 둔 권한
- 「적용」은 파일에 바로 걸지 않고 다음 저장 때 걺. 그때까지 저장할 변경으로 봄. 「암호 없애기」(암호 걸린 파일일 때)도 같음
- 새 암호로 저장한 뒤에는 그 문서를 소유자로 연 것으로 봄. 암호는 작업자 메모리에만 있고 저장하지 않음

### 저장 흐름

- 화면: 시안 「저장하지 않은 변경」, 「처음 저장할 때」, 「다른 이름으로 저장」. 고친 내용이 있으면 이름 옆 점과 파란 「저장」 단추가 나옴

#### 저장 방식(7단계)

- 열린 문서는 저장하지 않음. 열 때 받은 파일(저장한 뒤에는 저장한 바이트)을 다시 연 사본에 열린 문서의 문서 사전(`Root`)을 `graftObject`로 옮겨 심고 `garbage`로 전체 저장함(「추출」과 같은 방식). 열린 문서와 실행 취소 기록은 그대로임
- 쓴 뒤에는 작업자에 그 바이트를 넘겨 파일로 삼음. 다음 저장은 그 바이트에서 시작하고, 저장한 때의 저널 위치를 기억함
- 저장할 변경: 저널 위치가 저장한 때와 다르거나, 다음 저장에 걸 새 암호가 있음
  - 저장 뒤 실행 취소하면 다시 생기고, 다시 실행으로 돌아오면 없어짐
  - 저장한 단계를 실행 취소한 뒤 새로 고치면 그 저장 상태로는 돌아갈 수 없어 늘 변경이 있음
  - mupdf `hasUnsavedChanges()`는 쓰지 않음. 열린 문서를 저장하지 않아 저장 뒤에도 값이 바뀌지 않음(추정)
- 증분 저장은 쓰지 않음. 그래서 전자 서명(인증서 서명)이 든 문서는 저장하면 서명이 깨질 수 있음(확인하지 않음)
- 저장할 때 열려 있던 메모 편집 칸의 변경도 기다렸다가 함께 저장함

#### 제자리 저장

- ⌘S(윈도우는 Ctrl+S)와 도구 모음 「저장」 단추. 저장할 변경이 없으면 그렇게 알림
- 파일 핸들이 있으면(파일 열기 단추, 끌어 놓기, 최근 문서로 연 파일) 쓰기 허락을 받아 `createWritable()`로 씀. 처음 쓸 때 크롬이 허락을 물음
- 주소창으로 연 파일(file://)은 핸들이 없어 「원본 파일에 저장하려면 한 번 골라 주세요」 창에서 같은 파일을 고름
  - 고르는 창은 연 파일이 바탕 화면·문서·내려받기 폴더에 있으면 그 폴더에서 시작함
  - 고른 핸들은 최근 문서 항목에 남아, 같은 주소로 다시 열어도 바로 씀
- 웹 주소로 연 문서와 내려받기로 저장한 문서는 쓸 파일이 없어 다른 이름으로 저장을 엶
- 따로 묻는 저장 전 확인 창은 두지 않음. 처음 쓸 때 크롬이 쓰기 허락을 묻고, 주소창으로 연 파일은 「처음 저장할 때」 창이 알림

#### 다른 이름으로 저장

- ⇧⌘S(윈도우는 Ctrl+Shift+S)와 「더 보기」 메뉴
- 파일 이름 처음 값은 「원래 이름-메모.pdf」. 이미 「-메모」로 끝나면 그대로 둠
- 위치: 내려받기(브라우저 내려받기 폴더) 또는 다른 곳 고르기(`showSaveFilePicker`). 처음 값은 환경 설정
- 암호와 권한: 위 「암호가 걸린 파일을 다시 저장할 때」
- 메모·판서: 함께 저장, 또는 쪽에 굳혀 저장. 굳히면 사본에서 `bake(true, false)`로 주석을 쪽 내용에 그려 넣고 양식 칸은 그대로 둠. 주석 권한이 없으면 고를 수 없음
- 저장하면 문서는 새 파일을 따름(이름, 다음 제자리 저장 자리, 북마크, 임시 보관). 쪽에 굳혀 저장한 사본은 따르지 않고 원래 파일을 계속 따름

#### 닫기 전 알림

- 다른 문서를 열 때: 「저장하지 않은 변경이 있습니다」 창(저장, 저장하지 않고 닫기, 취소)
  - 바뀐 것을 「메모 2개와 펜 판서 5획을」처럼 세어 보여 줌. 세는 이름은 메모, 강조, 도형, 펜 판서, 지우개, 고침, 양식, 쪽 변경, 암호 변경
  - 저장한 단계를 실행 취소로 넘어갔으면 세지 않고 「고친 내용을」로 씀. 임시 보관본이 있으면 언제 보관했는지 덧붙임
  - 「저장하지 않고 닫기」는 임시 보관본도 지움
- 탭이나 창을 닫을 때: `beforeunload`로 크롬 기본 확인 창을 띄움. 문구는 바꿀 수 없음

#### 「더 보기」 메뉴

- 도구 모음 맨 끝 「더 보기」 단추의 메뉴: 다른 이름으로 저장…, 암호와 권한…, 인쇄…, 환경 설정
- 시안에는 단추만 있고 메뉴는 없어, 시안 「보기 설정과 읽기 테마」 메뉴의 모양을 따름

## 북마크와 주석 목록

### 북마크

- 화면은 시안 「북마크」. 「이 쪽에 북마크 추가」로 보고 있는 쪽에 붙임(쪽마다 하나). 이름은 그 쪽이 든 목차 항목 이름이고, 없으면 「N쪽」
- 두 번 눌러 이름을 바꾸고(Enter나 바깥을 누르면 정하고 Esc는 취소), 끌어서 순서를 바꾸고, ×로 지움. 보고 있는 쪽의 북마크를 표시함
- 작은 쪽과 「쪽」 모드의 쪽에 빨간 리본으로 표시함(시안 「주 화면」)
- 파일이 아니라 브라우저(`bookmarks`)에 연 파일의 지문으로 둠. 그래서 권한과 상관없이 씀(「권한 대응표」)
- 북마크는 쪽 객체를 따라감. 쪽을 옮기면 함께 옮겨지고, 쪽을 지우면 숨었다가 실행 취소하면 돌아옴. 브라우저에는 쪽 번호로 둠(객체 번호는 저장하면 바뀜)
- 저장하면 새 파일의 지문으로 옮겨 감. 제자리 저장은 원래 지문의 항목을 지우고, 다른 이름으로 저장은 원래 파일의 북마크를 남김
- 남는 것
  - 쪽을 옮기거나 지우고 저장하지 않은 채 닫으면, 원래 파일을 다시 열 때(임시 보관본을 되살리지 않으면) 북마크가 바뀐 쪽 번호를 가리킴
  - 쪽을 지운 채로 닫으면 그 쪽의 북마크는 남지 않음

### 주석 목록

- 화면은 시안 「주석 목록」. 사이드바 「주석」 탭에 문서 전체 주석을 쪽별로 늘어놓음
- 각 줄은 종류 이름과 메모 글이나 강조한 본문 글. 펜 판서는 획 수를 보여 줌
- 색 칩(검정을 뺀 네 색)으로 한 색만 남김. 누르면 그 쪽으로 가서 주석을 고름
- 탭이 보일 때 읽고, 문서가 바뀐 뒤 다시 보일 때 다시 읽음
- 남는 것: 모든 쪽을 작업자에서 한 번에 읽어 쪽과 주석이 아주 많은 문서는 느릴 수 있음(시험하지 않음)

## 인쇄

- 화면은 시안 「인쇄」. ⌘P(윈도우는 Ctrl+P), 도구 모음 인쇄 단추, 「더 보기」 메뉴로 엶
- 범위: 전체, 지금 쪽, 고른 쪽
  - 「고른 쪽」을 누르면 「1-3, 5」처럼 적는 쪽 번호 칸이 나옴(시안에 없는 칸). 「쪽」 모드에서 고른 쪽이 처음 값이고, 범위가 틀리면 칸 아래에 알림
- 메모·판서 함께 인쇄(처음 값 켜짐). 끄면 주석 없이 그림
- 작업자가 고른 쪽을 150dpi PNG 그림으로 그려 인쇄할 때만 보이는 자리에 넣고 `window.print()`로 크롬 인쇄 창을 엶
  - 종이 크기는 첫 쪽 크기(`@page size`)이고 여백은 0. 쪽마다 종이 한 장이고, 그림은 그 쪽의 크기(pt)로 가운데에 놓되 종이보다 크면 비율을 지켜 줄임
  - 그림 크기를 pt로 정하지 않으면 72dpi 그림은 픽셀 수대로 쪽의 72/96 크기로 찍힘(추정, CSS 1px이 1/96인치라서)
- 권한: `print`가 없으면 막음. `print`만 있고 `print-hq`가 없으면 72dpi로 그리고 창에 「이 문서는 저해상도 인쇄만 허용됩니다.」를 보여 줌
- 남는 것
  - 글자도 그림이라 크롬 기본 PDF 인쇄보다 흐릴 수 있음
  - 쪽이 많으면 그리는 데 오래 걸리고 메모리를 씀. 쪽 수 제한은 두지 않음(시험하지 않음)
  - 크롬 인쇄 창의 「PDF로 저장」을 고르면 쪽 그림으로 된 암호 없는 PDF가 생김. 인쇄를 허용한 문서에서만 그럼

## 환경 설정

- 화면은 시안 「환경 설정」. 확장 팝업의 「설정」, 뷰어 「더 보기」 메뉴의 「환경 설정」, 크롬 확장 관리의 「확장 프로그램 옵션」에서 새 탭으로 엶
- 여는 방식: 주소창으로 연 PDF를 이 뷰어로 열기(파일 URL 접근 상태를 함께 보여 줌), 웹 PDF 자동 열기와 확장 아이콘으로만 열기(한 쌍, 「여는 길」), 처음 열 때의 쪽 표시(처음 값 연속 스크롤)와 사이드바(작은 쪽·목차·북마크·주석·닫기, 처음 값 작은 쪽)
- 펜과 메모: 도구의 색과 굵기 기억하기, 처음 값으로 되돌리기(「펜 판서」의 「도구」)
- 저장: 다른 이름으로 저장할 위치(처음 값 내려받기), 저장하지 않은 변경 임시 보관(처음 값 켜짐)
- 북마크와 보관 자료: 북마크를 붙인 문서와 임시 보관한 문서를 늘어놓고 문서별로 지움
- 정보와 라이선스: 버전, MuPDF.js(GNU AGPL 3.0, 확장 안의 `vendor/mupdf/LICENSE`), 나눔고딕(SIL OFL 1.1, `fonts/OFL.txt`)
  - 이 확장 자체의 라이선스와 소스 위치 안내는 넣지 않음. 「정해지지 않은 것」의 스토어 공개 여부·저장소 공개 범위와 함께 정할 일
- 시안에는 「여는 방식」 구역만 있음. 나머지 네 구역은 시안의 왼쪽 목록 이름과 설명(「여는 방식, 펜과 메모 기본값, 저장 방식, 북마크와 임시 보관 자료를 정합니다.」)을 따라 같은 모양으로 만듦
- 값은 브라우저(`settings`)에 둠. 열려 있는 뷰어는 다시 보일 때 값을 읽음. 쪽 표시·사이드바·도구 값은 다음에 뷰어를 열 때부터 씀

## 보안

- 암호는 저장하지 않고 기록에도 남기지 않음. 문서를 닫으면 메모리에서 버림
- 모르는 암호를 알아내는 기능은 넣지 않음
- 권한은 리더가 스스로 지키는 약속이지만 이 확장은 위 대응표대로 지킴
- 바깥 서버로 문서나 메모를 보내지 않음
- 넓은 호스트 권한은 기본으로 요청하지 않고, 사용자가 켤 때만 선택 권한으로 요청함
- PDF 안 자바스크립트는 켜지 않음(`enableJS()`를 부르지 않음. 기본값이 꺼짐인지는 확인 필요, `isJSSupported()`로 확인)

## 라이선스

- 판단이나 권고 없이 공식 문장과 출처만 적음

### mupdf.js

- 패키지 `license` 필드: `AGPL-3.0-or-later`(npm 레지스트리, 패키지 `package.json`)
- 패키지 README: 「MuPDF.js is available under Open Source AGPL and commercial license agreements.」 「If you cannot meet the requirements of the AGPL, please contact Artifex regarding a commercial license.」
- MuPDF 공식 문서 License 쪽: 「It imposes many conditions on users, including the need to release the full source code for systems built with it.」 「For those users that cannot (or do not want to) comply with the terms of the GNU AGPL, it is also offered under a commercial license.」
  - 출처: https://mupdf.readthedocs.io/en/latest/license.html
- Artifex 라이선스 안내
  - 「Most of our products are dual-licensed under open source with the GNU AGPLv3 license … or with commercial license agreements.」
  - 「Any modifications to our open-source must be disclosed under the AGPL, including sharing the modified code with any users interacting with it.」
  - 「When using our open-source under AGPL, you ideally should mention our open-source and include AGPL license details in the PDF metadata. You ideally should also retain the producer line in all PDFs created or modified using our open-source.」
  - AGPL 항목 요약 표: 「Full source code disclosure (including your app code)」
  - 상용: OEM Distribution License, Subscription License(둘 다 「No need to disclose your code」, 「Annual reporting on volume of distribution」, 「Per-copy cost with a quarterly minimum fee」). 가격은 쪽에 없음
  - 출처: https://artifex.com/licensing

### GNU AGPL-3.0 원문

- 6조(Conveying Non-Source Forms): 목적 코드(이 확장에서는 묶인 JS와 WASM)를 건네면 「machine-readable Corresponding Source」를 함께 건네야 함. 6조 d: 네트워크 서버에서 내려받게 하면 소스를 다른 서버에 두어도 되나 「clear directions next to the object code saying where to find the Corresponding Source」를 둬야 함
- 「Corresponding Source」 정의: 「all the source code needed to generate, install, and (for an executable work) run the object code and to modify the work, including scripts to control those activities」
- 5조 c: 「You must license the entire work, as a whole, under this License to anyone who comes into possession of a copy.」
- 13조(Remote Network Interaction): 수정한 프로그램을 네트워크로 쓰게 하면 그 사용자에게 소스를 받을 기회를 줘야 함
- 출처: https://www.gnu.org/licenses/agpl-3.0.txt

### 나눔고딕

- `OFL.txt` 첫머리: 「Copyright (c) 2010, NHN Corporation (http://www.nhncorp.com), with Reserved Font Name Nanum, Naver Nanum, NanumGothic, Naver NanumGothic, NanumMyeongjo, Naver NanumMyeongjo, NanumBrush, Naver NanumBrush, NanumPen, Naver NanumPen.」 「This Font Software is licensed under the SIL Open Font License, Version 1.1.」
- 조건 1: 「Neither the Font Software nor any of its individual components, in Original or Modified Versions, may be sold by itself.」
- 조건 2: 「Original or Modified Versions of the Font Software may be bundled, redistributed and/or sold with any software, provided that each copy contains the above copyright notice and this license.」
- 조건 3: 「No Modified Version of the Font Software may use the Reserved Font Name(s) unless explicit written permission is granted by the corresponding Copyright Holder.」
- 조건 5: 「The requirement for fonts to remain under this license does not apply to any document created using the Font Software.」
- 확장에는 받은 파일을 고치지 않고 넣었고, `OFL.txt` 전문을 같은 폴더(`static/fonts/`)에 둠
- 출처: Google Fonts 공식 저장소 `ofl/nanumgothic`. 커밋 주소와 sha256은 README.md

### 이 프로젝트에 걸리는 사실

- 크롬 웹 스토어나 릴리스로 확장을 나눠 주는 것은 6조의 「convey」에 해당하는 배포 행위임(사실 기술이며 법률 판단 아님)
- 확장은 서버 없이 사용자 컴퓨터에서 돎. 13조의 네트워크 상호작용 조항이 이 구조에 걸리는지는 판단하지 않음
- 주인의 다른 앱은 저장소를 공개해 `docs/`를 GitHub Pages로 씀. 공개 저장소라면 6조 d의 「소스 위치 안내」를 스토어 설명이나 확장 안에 둘 수 있음(방법의 예이며 권고 아님)

## 구현 순서

- 단계마다 써 볼 수 있는 결과가 나오게 나눔

1. 뼈대: MV3 매니페스트(CSP `'wasm-unsafe-eval'`), mupdf.js를 모듈 워커에 올림, 로컬·웹 PDF 열기, 쪽 그리기, 연속 스크롤, 확대
2. 읽기 기능: 작은 쪽, 목차, 찾기, 글자 선택·복사, 링크, 보기 설정(한 쪽·두 쪽 보기, 읽기 테마), 최근 문서
3. 암호와 권한: 암호 입력, `authenticatePassword` 결과 표시, 권한 대응표, 소유자 암호로 권한 풀기, 사용자 암호로 연 문서를 `encrypt=keep`으로 저장했을 때 원래 암호와 권한이 남는지 확인하는 시험
4. 메모: 붙임 메모·강조·글 상자·도형, 양식 채우기, 이미 있는 주석 읽기·고치기, 저널로 실행 취소
5. 펜 판서: 펜·형광펜·지우개, 획 매끄럽게, 고른 굵기 Ink 주석 저장과 재편집, 손글씨 서명
6. 쪽 관리: 빈 쪽 추가, 삭제, 회전, 순서, 바깥 PDF 끼워 넣기(`graftPage`), 추출
7. 저장 흐름: 제자리 저장, 다른 이름으로 저장(암호 유지·변경·풀림), 암호 설정·변경, 임시 보관과 되살리기, 닫기 전 알림, 북마크와 주석 목록 탭, 인쇄, 환경 설정(웹 PDF 자동 열기 포함)
8. 배포: 스토어 제출이나 릴리스 전에 작업 지침(`AGENTS.md`)의 규칙대로 README.md, 앱 소개용 웹 페이지, 블로그 HossamApps 페이지의 카드를 갱신하거나 새로 씀. 카드 원본은 hossam-blog 저장소 `blog` 가지의 `_data/apps.yml`과 카드 그림 `assets/img/apps/hossam-pdf-viewer.jpg`(1600x840 jpg)

## 정해지지 않은 것

### 주인이 정할 것

#### 스토어 공개 여부

- 사실: AGPL 6조는 배포 때 소스 제공을 요구함(「라이선스」 절). 상용 라이선스는 가격 문의형
- 보기: 크롬 웹 스토어 공개, 스토어 비공개(링크 있는 사람만), 스토어 없이 개발자 모드로 직접 설치

#### 저장소 공개 범위

- 사실: 저장소는 GitHub 비공개 저장소 `hossam-pdf-viewer`로 만들었고 기본 폴더는 `~/workspace/hossam-pdf-viewer`임. AGPL 소스 제공 방법과 함께 정할 일
- 보기: 공개로 바꿈, 비공개 유지

#### 소개 웹 페이지 자리와 주소

- 사실: 주인의 다른 앱은 저장소 `main` 가지의 `docs/` 폴더를 GitHub Pages로 쓰고 주소는 `hossam.kr` 아래 이름을 씀(예: hossam-repo-sync는 `hrs.hossam.kr`). 비공개 저장소의 Pages는 GitHub 요금제에 따라 다름(확인 필요)
- 블로그 HossamApps 카드는 이 페이지 주소로 이어지므로(`_data/apps.yml`의 `url`) 카드를 만들기 전에 주소가 정해져야 함
- 보기: 저장소 `docs/` + GitHub Pages(주소는 주인 지정), 그 밖의 자리(주인 지정)

#### README·소개 페이지 문장 형식

- 사실: 파일로 남기는 글은 쓰기 전에 문장 형식을 주인에게 확인받음. 지금 README에는 개조식으로 쓴 글꼴 단락만 있음(위 「문서 문장 형식」)
- 보기: 개조식, 평서문(~다), 높임말(~합니다)

### 확인하지 못한 것

- `annotate`·`form` 값을 mupdf가 권한 비트에서 계산하는 방식
- mupdf가 만든 Ink 외형이 다른 PDF 뷰어에서 같은 모양으로 보이는지
- 한글을 넣은 외형(글꼴 파일 없이 이름만 남긴 `Batang`)을 다른 PDF 프로그램이 어떤 글꼴로 그리는지, 너비표대로 띄우는지
- esbuild 묶음에서 `import.meta.url` 기준 WASM 경로가 유지되는지
- PDF 자바스크립트 기본 상태
- 응답 머리글 조건으로 웹 PDF를 뷰어로 돌리는 방법이 실제로 되는지
- 확장 페이지에서 file:// 를 읽을 때 필요한 권한, `beforeunload` 동작, 파일 권한 유지 방식
- 모든 사이트 권한을 돌려줄 때(`chrome.permissions.remove`) 사이트마다 따로 받은 권한도 함께 사라지는지
- 확장 팝업에서 권한을 물을 때 팝업이 닫히는지
- 탭을 닫을 때 시작한 임시 보관이 끝나는지
- 크롬 인쇄 창이 `@page size`대로 종이 크기를 고르는지, 실제 종이에 쪽 크기대로 찍히는지
- 전자 서명이 든 문서를 전체 저장했을 때 다른 프로그램이 서명을 어떻게 보는지
- 위 항목은 모두 실행 확인이 필요하고, 시험은 주인 승인 뒤에만 함
