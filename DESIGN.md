# Hossam PDF Viewer 설계 문서

- 상태: 2판(2026-12-18). 라이브러리와 주석 저장 방식은 주인이 정함. 기능 목록은 시안 확정 전이라 바뀔 수 있음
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

### 문서 문장 형식

- 이 프로젝트의 분석 기록, 설계 문서, 작업 지침, README는 개조식(끝에 마침표 없음)

## 더할 기능(시안 확정 전)

### 주인 요청

- 뷰어: 한 쪽·연속 스크롤, 확대·쪽 맞춤·폭 맞춤
- 메모: 붙임 메모, 강조·밑줄·취소선, 글 상자
- 펜 판서: 펜·형광펜·지우개, 색·굵기·투명도, 실행 취소
- 저장과 재편집: 저장한 메모·판서를 다시 열어 고침
- 쪽 관리: 빈 쪽 추가, 쪽 삭제
- 끼워 넣기: 작은 쪽 보기에 바깥 PDF를 끌어다 놓아 놓은 자리에 넣음
- 사이드바: 목차, 작은 쪽, 북마크
- 암호와 권한: 열기 암호로 열기, 권한에 따라 기능 제한

### 시안에 함께 보여 준 후보

- 문서 안 찾기
- 사이드바 주석 목록 탭(쪽별, 색 필터, 누르면 이동)
- 도형(사각·원·화살표)
- 쪽 회전, 순서 바꾸기, 추출(고른 쪽을 새 PDF로)
- 인쇄
- 읽기 테마(밝은·어두운·세피아), 두 쪽 보기
- 암호 설정·변경(소유자 권한일 때만)
- 손글씨 서명(펜 부품 재사용)
- 양식 채우기
- 도장, 목차 편집(후순위)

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

### 화면 쪽에서 직접 만드는 것

- 글자 층: PDF.js처럼 DOM 글자 층을 만들어 주는 부품이 없음. 선택은 `StructuredText`의 좌표 API로 하고, 선택 영역은 캔버스 위 덧그림 층에 그림
- 주석 편집 층: 주석을 고를 때 테두리·손잡이를 보여 주는 층. 저장 형식은 mupdf.js가 맡음
- 펜 획 매끄럽게: mupdf.js 형식 선언에 획을 매끄럽게 하는 함수는 없음. 점 거르기와 곡선 맞추기를 직접 씀. 필압으로 굵기가 바뀌는 모양을 원하면 perfect-freehand(MIT, 약 4.5KB)를 더할 수 있음(주인 확인 필요, 아래 「정해지지 않은 것」)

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

## 여는 길

- 로컬 파일(file://): 주소가 .pdf면 자기 뷰어로 바꿔 엶. 「파일 URL 접근 허용」이 꺼져 있으면 켜는 방법을 안내함
- 웹 주소: 툴바 단추로 「이 탭을 뷰어로 열기」. 사용자가 설정에서 켜면 선택 호스트 권한을 요청해 .pdf 주소를 자동으로 엶
- 빈 뷰어: 파일 열기 단추와 끌어다 놓기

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
- 소유자 암호로 권한 풀기: 열린 문서에 `authenticatePassword`를 한 번 더 불러 4나 6이 나오면 모든 기능을 허용함. 풀린 상태를 얼마나 유지할지는 「시안에서 달라진 점」 참고
- 암호화 방식 표시는 `getMetaData("encryption")`로 읽음

### 권한 조회

- `hasPermission(perm)`에 넣는 값: `"print"`, `"edit"`, `"copy"`, `"annotate"`, `"form"`, `"accessibility"`, `"assemble"`, `"print-hq"`
- 상수 `Document.PERMISSION_EDIT`는 1.28.6 패키지에서 `"eedit"`로 잘못 적혀 있어 권한표에 없는 값이 됨(`mupdf.js` 1622행, 형식 선언 같음). `"edit"` 문자열을 직접 씀
- 공식 문서의 `PERMISSION_COPY` 설명도 값이 `"edit"`로 적혀 있음. 코드는 `"copy"`가 맞음
- 소유자 암호로 열었을 때 `hasPermission`이 모두 참을 돌려주는지는 문서에 없음(확인 필요). 그래서 위처럼 `authenticatePassword` 결과로 먼저 가름

### 권한 대응표

- 사용자 암호나 빈 암호로 연 경우에만 적용함. 소유자로 열었거나 암호가 없는 파일은 모두 허용

| 권한 | 없을 때 막는 것 |
| --- | --- |
| `print`, `print-hq` | 둘 다 없으면 인쇄. `print`만 있으면 낮은 해상도 인쇄로 안내(확인 필요: 크롬 인쇄에서 해상도를 낮출 방법) |
| `copy` | 글자 선택 복사. 찾기와 화면 읽기는 허용 |
| `annotate` | 메모·강조·글 상자·펜·도형·서명의 추가·수정·삭제와 그 저장 |
| `form` | `annotate`가 없어도 `form`이 있으면 양식 입력만 허용 |
| `accessibility` | 막지 않음 |
| `assemble` | 쪽 추가·삭제·회전·순서·끼워 넣기·추출과 목차 편집 |
| `edit` | 이 확장에는 본문 편집이 없어 막을 기능이 거의 없음 |

- 브라우저에 두는 쪽 북마크는 파일을 바꾸지 않아 항상 허용
- 막힌 기능은 회색으로 두고 까닭을 보여 줌. 「소유자 암호로 권한 풀기」 입력 칸을 둠
- `annotate`와 `form`의 관계는 PDF 권한 비트 6·9를 따른 것. mupdf가 두 값을 비트에서 어떻게 계산하는지는 C 소스를 읽지 않아 확인 필요

## 데이터 형식

### 파일 안 주석

| 기능 | 주석 종류(`createAnnotation`) | 주요 API |
| --- | --- | --- |
| 붙임 메모 | `Text` | `setContents`, `setIcon`, `setIsOpen` |
| 강조·밑줄·취소선 | `Highlight`, `Underline`, `StrikeOut` | `setQuadPoints`(찾기·선택의 `Quad`를 그대로 씀) |
| 글 상자 | `FreeText` | `setContents`, `setDefaultAppearance(font, size, color)`, `setRichContents` |
| 펜·형광펜 | `Ink` | `setInkList`, `addInkListStroke`, `addInkListStrokeVertex`, `setBorderWidth`, `setOpacity` |
| 도형 | `Square`, `Circle`, `Line` | `setRect`, `setLine`, `setLineEndingStyles`, `setInteriorColor` |
| 손글씨 서명 | `Ink` 또는 `Stamp` | `setStampImage(image)` |

- 공통: `setColor`, `setAuthor`, `setCreationDate`, `setModificationDate`. 바꾼 뒤 `update()`로 외형 스트림을 다시 만듦
- 형광펜은 `Ink`에 `setOpacity`로 투명도를 줌. 겹침 모드(곱하기)는 외형 스트림을 직접 써야 함(`setAppearance`, 확인 필요)
- 필압: PDF `Ink` 주석에는 필압을 담는 자리가 없음. 굵기가 바뀌는 모양을 남기려면 `setAppearanceFromDisplayList`나 `setAppearance`로 외형을 직접 그려야 함. 이때 `update()`를 다시 부르면 외형이 고른 굵기로 바뀔 수 있음(확인 필요)
- 우리가 만든 주석은 `getObject()`로 주석 사전을 얻어 자체 키(예: 원본 점 배열)를 `put`으로 넣어 구분함. 다른 프로그램은 모르는 키를 무시함(PDF 규칙, 추정)

### 이미 있는 주석 고치기

- 열 때 쪽마다 `getAnnotations()`로 모든 주석을 읽음. 다른 프로그램이 만든 주석도 같은 `PDFAnnotation` 객체로 나옴
- 종류별로 `hasInkList()`, `hasQuadPoints()`, `hasRect()` 같은 함수로 고칠 수 있는 속성을 가려 편집 손잡이를 보여 줌
- 이 확장이 모르는 종류(파일 첨부, 소리 등)는 보이기만 하고 고치지 않음
- `getFlags()`의 `IS_READ_ONLY`, `IS_LOCKED`, `IS_LOCKED_CONTENTS`가 켜진 주석은 고치지 않음
- 고친 뒤 `update()`를 부르면 원래 프로그램이 만든 외형이 mupdf가 만든 외형으로 바뀜(공식 문서 「Update the appearance stream」)

### 저장 전 변경의 임시 보관

- 실행 취소는 mupdf의 저널(`enableJournal`, `beginOperation(name)`/`endOperation()`, `undo`/`redo`)로 함. `getJournal()`이 단계 이름 목록을 줌
- 브라우저가 닫혀도 남기려면 일정 간격과 창을 떠날 때 `saveToBuffer("incremental")` 결과를 IndexedDB에 넣음. 다시 열 때 원본 파일 지문이 같으면 「저장하지 않은 변경이 있음」을 알리고 되살림
- 임시 보관본은 원본과 같은 암호로 암호화된 상태임(`encrypt` 기본값 `keep`). 암호 문자열 자체는 보관하지 않음
- 저널을 파일에 함께 저장하는 `saveJournal` 계열 API는 이 패키지 형식 선언에 없음

### 브라우저 저장소(IndexedDB)

- 저장하지 않은 변경의 임시 보관본
- 사용자 쪽 북마크(문서 지문으로 짝 지음)
- 파일 핸들(다음에 제자리 저장할 때 다시 허락받음)
- 펜 색·굵기 같은 도구 설정과 서명

## 쪽 관리

- 빈 쪽 추가: `addPage(mediabox, rotate, resources, contents)`로 쪽 객체를 만들고 `insertPage(at, obj)`로 쪽 트리에 넣음. `addPage`만으로는 쪽 트리에 들어가지 않음(공식 문서)
- 쪽 삭제: `deletePage(index)`
- 순서 바꾸기·여러 쪽 삭제·복제: `rearrangePages(pages)`. 목록에 없는 쪽은 지워지고, 같은 번호를 두 번 넣으면 복제됨
- 쪽 회전: 쪽 객체의 `/Rotate` 값을 `getObject().put("Rotate", n)`으로 바꿈(전용 함수는 없음)
- 다른 PDF에서 쪽 가져오기: 바깥 파일을 `Document.openDocument`로 열고 `graftPage(to, srcDoc, srcPage)`. 여러 쪽이면 `newGraftMap()`의 `graftPage`를 써서 공용 자원을 한 번만 복사함
- 가져올 바깥 PDF가 암호 PDF면 그 파일의 암호도 따로 물음
- 추출: 새 `PDFDocument()`에 고른 쪽을 `graftPage`로 옮겨 `saveToBuffer`
- 지운 쪽의 PDF 객체는 `garbage` 옵션 없이 저장하면 파일에 남아 포렌식 도구로 되살릴 수 있음(공식 문서). 쪽을 지운 뒤 저장할 때는 `garbage`를 붙여 전체 저장함
- 목차가 지운 쪽을 가리키면 그 항목을 어떻게 할지는 확인 필요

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
| 유지 | `encrypt=keep`(기본) | 원래 암호화 사전을 그대로 씀. 사용자 암호만 알고 열었어도 원래 소유자 암호가 유지되는지는 확인 필요(추정: 유지) |
| 주석만 고침 | `incremental` | 원래 바이트 뒤에 바뀐 객체만 덧붙임. 지운 쪽이 있거나 수리된 파일이면 `canBeSavedIncrementally()`가 거짓 |
| 변경 | `encrypt=aes-256,user-password=…,owner-password=…,permissions=N` | 새 암호와 권한으로 다시 걺 |
| 풀림 | `encrypt=none` | 암호 없는 파일이 됨 |

- 소유자로 열었을 때만 「변경」과 「풀림」을 보여 줌
- 사용자 암호로 열었을 때는 「유지」만 보여 줌. 단 `keep`이 원래 소유자 암호와 권한을 그대로 남기는지 확인되기 전에는 저장 정책을 주인이 정함
- `permissions=NUMBER`가 PDF `/P` 값(음수 포함 32비트 정수)인지, 권한 비트만 담은 값인지는 문서에 없음(확인 필요)

### 저장 흐름

- 제자리 저장: 파일 핸들의 `createWritable()`에 `saveToBuffer` 결과를 씀. 핸들이 없으면(file:// 로 연 경우) 처음 저장할 때 사용자가 파일을 한 번 고름
- 저장 전 확인: 원본 파일이 바뀐다는 사실을 처음 저장할 때 알림
- 창을 닫기 전에 `hasUnsavedChanges()`가 참이면 알림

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

### 이 프로젝트에 걸리는 사실

- 크롬 웹 스토어나 릴리스로 확장을 나눠 주는 것은 6조의 「convey」에 해당하는 배포 행위임(사실 기술이며 법률 판단 아님)
- 확장은 서버 없이 사용자 컴퓨터에서 돎. 13조의 네트워크 상호작용 조항이 이 구조에 걸리는지는 판단하지 않음
- 주인의 다른 앱은 저장소를 공개해 `docs/`를 GitHub Pages로 씀. 공개 저장소라면 6조 d의 「소스 위치 안내」를 스토어 설명이나 확장 안에 둘 수 있음(방법의 예이며 권고 아님)

## 구현 순서

- 단계마다 써 볼 수 있는 결과가 나오게 나눔

1. 뼈대: MV3 매니페스트(CSP `'wasm-unsafe-eval'`), mupdf.js를 모듈 워커에 올림, 로컬·웹 PDF 열기, 쪽 그리기, 연속 스크롤, 확대
2. 읽기 기능: 작은 쪽, 목차, 찾기, 글자 선택·복사, 링크
3. 암호와 권한: 암호 입력, `authenticatePassword` 결과 표시, 권한 대응표, 소유자 암호로 권한 풀기
4. 메모: 붙임 메모·강조·글 상자, 이미 있는 주석 읽기·고치기, 저널로 실행 취소
5. 펜 판서: 펜·형광펜·지우개, 획 매끄럽게, Ink 주석 저장과 재편집
6. 쪽 관리: 빈 쪽 추가, 삭제, 회전, 순서, 바깥 PDF 끼워 넣기(`graftPage`), 추출
7. 저장 흐름: 제자리 저장, 다른 이름으로 저장(암호 유지·변경·풀림), 임시 보관과 되살리기, 닫기 전 알림, 북마크와 주석 목록 탭
8. 배포: 스토어 제출이나 릴리스 전에 작업 지침(`AGENTS.md`)의 규칙대로 README.md와 앱 소개용 웹 페이지의 소개 내용을 갱신하거나 새로 씀

## 시안에서 달라진 점(주인 확정 전)

- 시안(`mockup/index.html`)이 이 문서 1판과 다르게 그린 것. 주인이 시안을 확정한 뒤 본문에 옮김
- 두 쪽 보기: 시안 보기 설정에 넣었음. 본문 「더할 기능」에는 후보로만 있음
- 소유자 암호로 권한 풀기: 시안은 「창을 닫을 때까지」 유지로 그림. 본문에는 유지 기간을 적지 않았음
- 다른 이름으로 저장: 시안에 「암호와 권한 원래대로 유지」 선택이 있음. mupdf.js에서는 `encrypt=keep`에 해당
- 웹 PDF 열기: 시안은 기본이 툴바 아이콘으로만 열기이고, 자동 열기는 환경 설정에서 켬
- 브라우저 저장: 시안은 최근 문서·서명·북마크를 브라우저에 둠. 본문 「브라우저 저장소」에는 최근 문서가 없음
- 암호 방식: 시안의 암호 설정 화면은 AES-256으로 그림. 본문 저장 옵션의 `encrypt=aes-256`에 대응

## 정해지지 않은 것

### 주인이 정할 것

#### 사용자 암호만 알 때의 저장

- 사실: `encrypt=keep`이 기본이고 원래 암호화 사전을 쓰지만, 사용자 암호로 열었을 때 원래 소유자 암호와 권한이 그대로 남는지는 실행해 보지 않아 확인 필요
- 보기
  - 원래 암호와 권한 그대로 저장(`keep`). 확인 시험 뒤에만 켬
  - 주석만 증분 저장 허용, 쪽 편집 저장은 막음
  - 쪽 편집 저장 자체를 막고 「다른 이름으로 저장」만 허용

#### 주석 권한이 없는 PDF의 판서

- 사실: `annotate`가 없으면 파일 안 주석 저장은 권한표에 따라 막음
- 보기
  - 판서 자체를 막음
  - 브라우저에만 남는 판서를 허용(파일은 그대로, 이 컴퓨터의 이 브라우저에서만 보임)
  - 판서를 허용하되 저장 시 권한 없음을 알리고 막음

#### 웹 PDF 자동 열기

- 사실: 시안 기본값은 아이콘으로만 열기. 자동 열기를 켜면 선택 호스트 권한(`optional_host_permissions`)을 사용자 동작 안에서 요청함. 넓은 호스트 권한은 스토어 심사를 길게 할 수 있음
- 보기: 아이콘으로만(시안), 설정에서 켜는 자동 열기 포함(시안), 자동 열기 없음

#### 스토어 공개 여부

- 사실: AGPL 6조는 배포 때 소스 제공을 요구함(「라이선스」 절). 상용 라이선스는 가격 문의형
- 보기: 크롬 웹 스토어 공개, 스토어 비공개(링크 있는 사람만), 스토어 없이 개발자 모드로 직접 설치

#### 저장소 이름·자리·공개 범위

- 사실: 주인의 다른 앱은 `leekh4232/<앱 이름>` 형식과 `~/workspace/<앱 이름>` 기본 폴더를 씀. AGPL 소스 제공 방법과 함께 정할 일
- 보기: `hossam-pdf-viewer` 공개 저장소, 같은 이름 비공개 저장소, 다른 이름(주인 지정)

#### 소개 웹 페이지 자리

- 사실: 작업 지침에 「저장소를 만들 때 정함」으로 적혀 있음. 주인의 다른 앱은 `main` 가지의 `docs/` 폴더를 GitHub Pages로 씀. 비공개 저장소의 Pages는 GitHub 요금제에 따라 다름(확인 필요)
- 보기: 저장소 `docs/` + GitHub Pages, 블로그(hossam-blog) 앱 페이지만, 둘 다

#### 펜 필압 모양

- 사실: Ink 주석은 필압을 담지 못함. 굵기가 바뀌는 모양은 외형을 직접 그려야 하고, perfect-freehand(MIT, 약 4.5KB)를 쓰면 쉬움
- 보기: 고른 굵기 획만(mupdf만 씀), 필압 모양(perfect-freehand 추가)

#### 시안의 기능 범위

- 시안 31개 화면을 보신 뒤 뺄 기능을 정함

### 확인하지 못한 것

- `encrypt=keep`이 사용자 암호로 연 문서에서 원래 소유자 암호를 남기는지
- 소유자 암호로 열었을 때 `hasPermission`의 반환값
- `permissions=NUMBER`의 값 형식
- `annotate`·`form` 값을 mupdf가 권한 비트에서 계산하는 방식
- 직접 그린 Ink 외형이 `update()` 뒤에도 남는지, 다른 PDF 뷰어에서 같은 모양으로 보이는지
- esbuild 묶음에서 `import.meta.url` 기준 WASM 경로가 유지되는지
- PDF 자바스크립트 기본 상태
- macOS Chrome에서 와콤·Sidecar Apple Pencil 필압 전달
- 응답 머리글 조건으로 웹 PDF를 뷰어로 돌리는 방법이 실제로 되는지
- 확장 페이지에서 file:// 를 읽을 때 필요한 권한, `beforeunload` 동작, 파일 권한 유지 방식
- 위 항목은 모두 실행 확인이 필요하고, 시험은 주인 승인 뒤에만 함
