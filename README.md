# 냉각 논문 레이더 (cooling-radar)

냉각·열관리 분야의 논문을 매주 7편 골라 한국어로 정리해 주는 개인용 웹앱입니다.
화면과 저장소는 Google Apps Script + 스프레드시트이고, 논문 선별과 요약은 Claude가 합니다.

- 학술 DB에서 검색한 실제 논문만 추천하고, DOI를 Crossref에서 확인합니다.
- 이미 추천한 DOI는 다시 추천하지 않습니다.
- 무료 원문이 확인된 논문만 추천에 넣고, 나머지는 "참고 후보"로 남깁니다.
- 아카이브(메모·태그·검색·필터·정렬)를 지원합니다.
- 카드의 그림은 직접 그린 개념도이며, 논문 원문의 그림을 가져오지 않습니다.
- 학교 계정 비밀번호를 묻거나 저장하지 않습니다.

## 어떻게 작동하나

### 실행 방식 두 가지

| | A. PC 방식 | B. 자동 방식 |
|---|---|---|
| Claude 호출 | PC에 로그인된 Claude Code (구독) | Anthropic API 키 (종량 과금) |
| 실행 위치 | 내 PC | 구글 서버 (PC가 꺼져 있어도 됨) |
| 해야 할 일 | 매주 `weekly.cmd` 실행 후 파일 올리기 | 없음 |

스크립트 속성에 `ANTHROPIC_API_KEY`가 있으면 B, 없으면 A로 동작합니다.
두 방식 모두 같은 `src/*.gs` 코드를 씁니다. A는 `tools/local.js`가 구글 서비스를 흉내 내어 PC의 Node에서 실행합니다.

### 한 주 추천이 만들어지는 순서

| 단계 | 하는 일 | 코드 |
|---|---|---|
| 1. search | OpenAlex, Europe PMC, DOAJ, Crossref에서 분야별 검색. 이미 추천한 DOI 제외 | `searchAll_` |
| 2. score | Claude가 초록을 읽고 관련성 0~100점 채점. 60점 미만 제외 | `scoreCandidates_` |
| 3. verify | Crossref로 실존·논문 유형 확인, 무료 원문 여부 판정 | `verifyCandidate_` |
| 4. fill | 분야별 편수가 모자라면 다른 분야 후보로 채움 | `STEPS_.fill` |
| 5. summarize | 한국어 요약 작성. 원문 자료에 없는 숫자가 든 문장은 삭제 | `summarizePaper_`, `keepGroundedSentences` |
| 6. metrics | 저널 IF·SJR을 웹 검색. 공식 출처와 인용문이 있을 때만 표시 | `lookupMetrics_`, `validateIf` |
| 7. commit | 시트에 저장 | `STEPS_.commit` |

7편이 안 채워지면 검색 기간을 설정값에서 3년, 5년으로 넓히고, 마지막에는 넓은 검색어를 씁니다.
단계 이름은 `src/App.gs`의 `STEPS_`와 같습니다. Apps Script의 6분 제한 때문에 중간 상태를 시트에 저장하고 나눠서 실행합니다.

### 파일 구성

```
src/
  Core.gs          순수 로직: 관심 분야, 중복 제거, 순위, 수치·IF 검증, 주차 계산
  Services.gs      외부 호출: 학술 DB 검색, 원문 확인, Claude 요청문
  App.gs           시트 저장, 주간 작업, 트리거, 웹앱 API
  Index.html       화면 (탭 4개, 카드, 개념도)
  appsscript.json  권한·시간대 설정
tools/
  local.js         PC 실행 도구
  runfile.js       웹앱에 올릴 파일 만들기
test/              자동 테스트
weekly.cmd         Windows에서 이번 주 추천 만들기
```

## 설치

### 1) 웹앱 만들기 (A, B 공통)

1. https://script.google.com 에서 새 프로젝트를 만듭니다.
2. **프로젝트 설정**에서 `"appsscript.json" 매니페스트 파일을 편집기에 표시`를 켭니다.
3. `Core`, `Services`, `App`(스크립트)와 `Index`(HTML) 파일을 만들고 `src/`의 내용을 붙여넣습니다. `appsscript.json`도 바꿉니다. 처음 있는 `Code.gs`는 삭제합니다.
4. (B만) **프로젝트 설정 → 스크립트 속성**에 `ANTHROPIC_API_KEY`를 넣습니다. `OPENALEX_API_KEY`(무료, 권장)도 여기에 넣습니다.
5. `App` 파일에서 `setup` 함수를 한 번 실행하고 권한을 승인합니다. 요청 권한은 스프레드시트, 외부 요청, 트리거입니다.
6. **배포 → 새 배포 → 웹 앱**, 실행 계정 `나`, 액세스 `나만`으로 배포합니다.

키는 스크립트 속성에만 넣습니다. 코드나 시트에 적지 마세요.

### 2) PC 방식 준비 (A만)

필요한 것: Node.js 22 이상, `curl`, 로그인된 [Claude Code](https://claude.com/claude-code).
Windows에서는 `claude.exe`가 PATH에 있어야 합니다(네이티브 설치본). `claude.cmd`만 있으면 실행되지 않습니다.

```
node tools/local.js weekly
```

Windows에서는 `weekly.cmd`를 더블클릭해도 됩니다(기록은 `logs/weekly.log`).
약 10분 뒤 `output/추천_날짜.json`이 생깁니다. 웹앱의 **PC에서 만든 추천 파일 가져오기**로 올리면 끝입니다.

알아둘 점:

- PC 방식은 추천 이력을 `local-data/sheets.json`에 따로 보관합니다. 이 파일을 지우면 같은 논문이 다시 뽑힐 수 있습니다.
- 웹앱의 설정 탭에서 바꾼 값은 PC 실행에 반영되지 않습니다. 코드의 기본값을 바꾸세요.
- PC 방식은 OpenAlex 키를 읽지 않아 OpenAlex 검색을 건너뜁니다.

## 무엇을 수정하면 되나

| 바꾸고 싶은 것 | 파일 | 위치 |
|---|---|---|
| 관심 분야, 검색어 | `src/Core.gs` | `TOPICS` (새 분야는 `App.gs`의 `DEFAULT_SETTINGS.topics`에도 추가) |
| 주당 편수 (기본 7편) | `src/App.gs` | `TOTAL_PAPERS` |
| 관련성 기준 (기본 60점) | `src/App.gs` | `MIN_RELEVANCE` |
| 실행 요일·시각 (기본 월 9시 KST), 검색 기간 (기본 2년) | 웹앱 설정 탭 또는 `src/App.gs` | `DEFAULT_SETTINGS` |
| 우선할 저널 | `src/Core.gs` | `TOP_JOURNALS`, `prestigeTier` |
| 요약 말투·항목·길이 | `src/Services.gs` | `summarizePaper_` |
| 채점 기준, 연구실 설명 | `src/Services.gs` | `scoreCandidates_` |
| "우리 연구" 적용점의 기준 | `src/Services.gs` | `summarizePaper_`의 `applicability` |
| Claude 모델 (B) | 스크립트 속성 `CLAUDE_MODEL` | 기본값은 `Services.gs`의 `DEFAULT_MODEL` |
| Claude 모델 (A) | `tools/local.js` | `claudeCli`의 `--model` (기본 `sonnet`) |
| IF·SJR을 인정하는 사이트 | `src/Core.gs` | `OFFICIAL_HOSTS` |
| 색상·글꼴·배치 | `src/Index.html` | `<style>` |
| 개념도 그림 | `src/Index.html`의 `ART`, `src/Core.gs`의 `VISUAL_TYPES` | 새 그림은 두 곳 모두에 같은 이름으로 추가 |
| 논문에 항목 추가 | `App.gs`의 `TABLES.papers`, `Services.gs`의 요청 형식, `Index.html`의 `card` | 세 곳 |

### 고친 뒤

```
node --test
```

1. 테스트가 모두 통과하는지 확인합니다.
2. 화면만 확인하려면 `node tools/local.js serve` 후 http://localhost:8765 를 엽니다.
3. 바꾼 파일을 Apps Script 편집기에 붙여넣고 저장합니다.
4. **배포 → 배포 관리 → 수정 → 새 버전**으로 다시 배포해야 웹앱에 반영됩니다.

## 한계

- **요약은 틀릴 수 있습니다.** 자동 검사는 숫자가 원문 자료에 있는지만 봅니다. 조건, 비교 대상, 실험인지 해석인지는 원문에서 확인해야 합니다. 근거 페이지는 표시하지 않습니다.
- **IF·SJR 검사는 형식 검사입니다.** 중요한 값은 배지의 링크에서 직접 확인하세요.
- **학교 구독 열람 여부는 자동으로 확인하지 않습니다.**
