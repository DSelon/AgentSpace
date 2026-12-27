# AgentSpace 시스템 구조

AI 에이전트가 작업 전에 읽는 문서입니다. [작업별로 볼 파일](#2-작업별로-볼-파일)에서 읽을 파일을 고르고, 고치기 전에 [규칙과 함정](#5-규칙과-함정)을 확인합니다. 파일을 옮기거나 역할을 바꾸면 이 문서도 고칩니다.

표기: 경로는 `app/src/` 기준, `.ts`·`.tsx` 생략, `{a,b}`는 여러 파일

작업물과 명령은 `app/`

## 1. 전체 구조

```mermaid
flowchart LR
    R["renderer<br/>React 화면"] -->|"window.api"| P["preload"]
    P -->|"IPC invoke"| M["main<br/>에이전트·계정·파일·저장"]
    M -.->|"push 이벤트"| R
    M --> C["claude<br/>(Agent SDK)"]
    M --> X["codex app-server"]
    M --> G["agy acp"]
```

- `core/`: Electron·React와 무관한 순수 로직 (main·renderer 공용)
- `shared/`: 타입(`types`), AI별 선택지(`providers`), IPC 계약(`api`)
- 의존 방향: `main`·`renderer` → `core`·`shared`, `main`과 `renderer`는 서로 import하지 않음
- AI 종류(`Provider`): `claude`, `codex`, `antigravity`

## 2. 작업별로 볼 파일

CSS는 `renderer/styles/`에 있습니다.

### 에이전트·AI

| 고칠 것 | 볼 파일 |
|---|---|
| AI별 세션 열기, 모델·강도·권한 적용, `/model`·`/compact` | `main/{claude,codex,antigravity}/adapter`, 인터페이스 `main/agents/types` |
| 모델·강도·권한 선택지, 기본값 | `shared/providers` |
| 모델 이름 표기, 선택 메뉴 | `renderer/components/left/agentModels`, `core/{modelName,antigravityModels}` |
| 에이전트 생성·이름·삭제·설정, `/clear` | `main/agentManager`(`send`, `clear`), `renderer/components/left/AgentList`, `agents.css` |
| 목록·프로젝트·계정 순서 끌기 | `renderer/useDragReorder`, `core/agentOrder` |
| 프로세스 시작·중단·재시작, 메시지 대기열 | `main/agents/runner`, Claude 입력 `core/inputStream` |
| 출력이 대화·상태·컨텍스트에 반영되는 과정 | `main/agents/{stream,state}` |
| Claude 출력 해석 | `core/sdkMessages` |
| Codex 프로토콜·출력 해석 | `main/codex/{session,rpc}`, `core/{codexMessages,codexInput}` |
| Antigravity 프로토콜·출력 해석 | `main/antigravity/session`, `core/{acpMessages,acpInput}` |
| 서브에이전트 목록·대화 | `main/subagentTracker`, `main/antigravity/subagents`(agy 기록 파일), `renderer/format`(`subagentTree`) |
| 서브에이전트 이름 | 목록·탭 `renderer/format`(`subagentName`)과 로그·파일 표시·peer 말풍선 `core/promptSender`를 함께 수정. 원본 값은 AI별 해석 파일 |
| 에이전트 간 메시지 | `main/agents/relay`, `main/bridge`(MCP 서버) |
| CLI 실행 파일 탐색 | `main/{claude/claudePath,codex/codexPath,antigravity/agyPath}`, `app/scripts/fetch-agy.mjs` |

### 한도·계정

| 고칠 것 | 볼 파일 |
|---|---|
| 한도 도달, 자동 전환·재개 | `main/agents/limits`, `core/{limitFlow,limits,resets}` |
| 수동 계정 전환·제거와 전환 로그 | `main/ipc`(`switchAccount`, `removeAccount`) |
| 로그인, 계정 목록, 사용량 조회 | `main/accountService`(Claude, 공통), `main/{codex,antigravity}/accountService` |
| Claude 컨텍스트 창 크기(1M) | `main/accountService`(`AUTO_COMPACT_WINDOW`) |
| 사용량 값이 틀림 | 위 파일과 `core/{codexUsage,antigravityUsage,limits,codexMessages}`, `renderer/format`(`usageView`) |
| 사용량 주기 조회, 모델 목록 조회 | `main/refresher` |
| 전환 시 대화 문맥 이어가기 | `main/sessionTransfer`, `main/agents/transcripts`, `core/transcript` |
| 계정 폴더의 사용자 스킬 | `main/userSkills` |

### 파일·로그

| 고칠 것 | 볼 파일 |
|---|---|
| 파일 디렉토리 화면, 선택·메뉴·끌기 | `renderer/components/FileTree`, `renderer/components/tree/`, `renderer/{treeActive,treeGraft}`, `tree.css` |
| 만들기·이름 변경·이동·삭제·저장 | `main/files/edit`, `core/paths`, `FileTree`, `renderer/App`(`onMoved`, `onRemoved`), `renderer/removeOpenFiles` |
| 작업 에이전트·수정 표시 | `main/files/toolTracker`, `main/marks`, `renderer/treeMarks`, `components/tree/MarkCells` |
| Bash·외부 프로그램의 변경 감지, 주체 추정 | `main/files/{watch,changes}`, `core/actor`(`attributeActor`) |
| 도구 호출을 파일 추적에 연결 | Claude `main/toolHooks`, Codex·agy `main/agents/streamTools` |
| 파일 작업으로 볼 도구·Bash 명령 | `core/fileTools` |
| 트리 스캔, 파일·이미지 읽기 | `main/files/{tree,read,realPath}`, `core/paths` |
| 활동 로그 | `renderer/components/left/LogPanel`, `renderer/format`(`LOG_KINDS`, `filterLogs`), `log.css` |
| 파일 창, 코드 편집기 | `renderer/components/{FilePane,CodeView}`, `renderer/{fold,codeLines}`, `editor.css` |
| 마크다운·mermaid | `renderer/components/{Markdown,Mermaid}`, `renderer/{markdown,mdTasks,frontmatter,table,mermaidError}`, `markdown.css` |
| 사진·동영상 | `main/mediaServer`, `core/{media,imageZoom,imageLightbox}`, `components/{ImageViewer,ImageLightbox}`, `media.css` |

### 화면

| 고칠 것 | 볼 파일 (`renderer/components/` 기준) |
|---|---|
| 대화 창(에이전트·서브에이전트 공용) | `ChatPane`, `chat/{MessageItem,MessageText,useConversation}`, `renderer/{chatScroll,chatTable}`, `chat.css` |
| 도구 호출 표시, diff | `chat/ToolItem`, `core/toolDetail`(입력 축약 포함) |
| 생성 이미지 카드 | `chat/ToolItem`, `main/imageGeneration`, `main/agentManager`(`readGeneratedImage`) |
| 실행 중 스피너 | `chat/Spinner`, `renderer/spinnerVerbs` |
| 컨텍스트 칩 | `ChatPane`, `renderer/toolPhase`(툴팁). 80%·90% 기준이 두 파일에 따로 있음 |
| 상태 표시(휴식·작업·대기) | `renderer/format`(`statusView`), `base.css`, 사용처 `ChatPane`·`TabBar`·`left/AgentList` |
| 입력창, 첨부, 슬래시 메뉴 | `chat/{Composer,attachFile}`, `composer.css`, `core/{attachments,thumbSize}`(썸네일 크기) |
| 슬래시 명령 목록 | `main/ipc`(`listCommands`), `main/claude/commandService`, `core/codexCommands`, adapter의 `commands` |
| 승인·질문 카드 | `chat/{ApprovalCard,QuestionCard}`, `cards.css`, `main/{approvals,questions}` |
| 상단 바(프로젝트, 사용량) | `TopBar`, `UsageLabel`, `renderer/useFitTopBar`, `topbar.css` |
| 설정 창 | `SettingsDialog`, `settings.css`, `shared/types`(`Settings`) |
| 계정 창 | `AccountDialog`, `settings.css` |
| 탭, 탭 복원 | `TabBar`, `renderer/App`, `main/tabs`, `renderer/tabWheel`, `tabs.css` |
| 영역 배치·크기 조절 | `renderer/App`, `core/panelSizes`, `layout.css` |
| 왼쪽 패널 구성, 팝업 열림 상태 | `LeftPanel`, `left/popState` |
| 모달·팝오버·툴팁 | `{Dialogs,Popover,Tooltip}`, `popup.css` |
| 배지(초상화), AI 아이콘 | `{Initials,Icons}`, `avatar.css`, `provider.css` |
| 색·테마 | `renderer/theme.css`, `renderer/theme.ts` |

### 연결·저장

| 고칠 것 | 볼 파일 |
|---|---|
| IPC 메서드 추가 | `shared/api`(`InvokeApi`, `API_METHODS`), `main/ipc` (`preload/index`는 수정 불필요) |
| 화면에 새 상태 전달 | `shared/types`(`Snapshot`), `main/snapshot` |
| 저장 데이터 | `main/store` (userData의 `agentspace.json`) |
| 프로젝트 추가·전환·제거 | `main/ipc`(`activateProject`), `TopBar`, `main/agentManager` |
| 창 옵션, 앱 시작·종료 순서 | `main/{window,index}` |

## 3. 표에 없는 구조

- `main/agentManager`: 에이전트 기능의 공개 창구, `main/agents/` 부품 조립
- `main/fileService`: 파일 기능의 공개 창구, `main/files/` 부품 조립
- `main/context`: `ipc`·`snapshot`이 함께 쓰는 부품 묶음
- `main/providerAccounts`: AI별 계정 서비스 묶음
- `main/processTree`: 프로세스 트리 종료

## 4. 주요 흐름

### 메시지 전송에서 화면 표시까지

1. `chat/Composer` → `sendMessage` → `main/ipc` → `AgentManager.send`
2. 사용자 말풍선 저장 → `SessionRunner.dispatch` → `adapter.startTurn`
3. CLI 출력 → `runner`의 `pump` → `adapter.events`(공통 `AgentEvent`) → `StreamHandler.handle`
4. 대화는 `item`·`delta`·`tokens` 이벤트 → `chat/useConversation`
5. 상태는 `snapshot` 이벤트(80ms 병합) → `renderer/App`이 전체 교체

### 한도 도달에서 재개까지

1. `agents/stream`이 한도 감지 → `agents/runner`가 `LimitHandler.onLimit` 호출
2. 계정에 `limitedUntil` 기록, 로그 추가
3. `decideOnLimit`: 다음 계정 전환 또는 초기화까지 대기
4. 새 세션을 열 때 `prepareTranscript`가 대화 기록 복사
5. 설정의 `resumeMessage`(한도로 못 보낸 메시지가 있으면 대기 후 그 메시지)로 재개

## 5. 규칙과 함정

### AI별 동작

- 세션·설정의 AI별 차이는 `*/adapter`에 구현, `main/agents/`는 `ProviderAdapter`만 사용
- `AgentManager`·`ProviderAccounts`의 `claude`·`codex`·`antigravity` 필드 이름은 `Provider` 값과 동일해야 함(`this[provider]` 접근)
- `CodexRpc`는 Codex와 agy가 함께 사용: 수정 시 둘 다 확인

### 삭제·계정 폴더

- 계정 폴더에는 사용자 스킬 junction이 있음: `fs.rmSync(recursive)` 금지, `main/safeRemove`의 `removeSafe`·`removeSafeSync` 사용
- 앱은 인증 정보를 읽거나 저장하지 않음
- agy 계정은 `USERPROFILE`로 분리, `HOME`은 실제 홈 유지

### 상태·데이터

- 서브에이전트, 실행 상태, 승인·질문 대기열은 저장하지 않음
- 로그·파일 표시는 에이전트를 이름으로 식별: 이름 변경은 `AgentState.setName` 경유(옛 기록도 변경)
- 파일 경로 키는 프로젝트 상대 경로(`/` 구분)
- 렌더러가 보낸 경로의 검사는 기능마다 다름
  - 파일 읽기·편집: `resolveInside`와 `assertRealInside`
  - `readChatImage`: `assertRealInside` (절대 경로 허용)
  - `readGeneratedImage`: 카드에 기록된 경로인지 확인
  - `getTabs`: `resolveInside`만
- 저장 형식 변경 시 `Store`의 `load`에서 예전 데이터 호환
- `Snapshot`에 필수 필드를 추가하면 테스트의 가짜 스냅샷(`LeftPanel.test.ts`의 `makeSnap`)도 수정

### 화면

- `renderer/styles/index.css`의 import 순서 유지(같은 우선순위는 뒤 파일이 이김)
- 색은 `theme.css` 토큰 사용, 다크·라이트 두 값 정의
- 열린 탭은 숨겨도 마운트 상태 유지(`layer off`)
- 팝오버를 여는 버튼에는 `data-pop-trigger` 필요(없으면 다시 눌러도 닫히지 않음)
- 상단 바가 넘치면 `data-fit` 단계별로 숨김: `useFitTopBar`와 `topbar.css`를 함께 수정

### 실행·배포

- Agent SDK `query()`에는 `pathToClaudeCodeExecutable: resolveClaudePath()` 필수. 호출 파일이 늘면 `main/claude/claudePath.test.ts`의 목록도 수정
- 버전 문자열은 `package.json` 외에 `main/agents/common`, `main/codex/accountService`, `main/bridge`에도 있음
- 패키지 앱에서 실행할 바이너리는 `package.json`의 `asarUnpack`·`extraResources`에 포함

## 6. 테스트와 확인

- 테스트는 대상 옆 `*.test.ts` (vitest, node 환경)
- 에이전트 흐름: `main/agentManager.*.test.ts`
- 가짜 CLI: `main/testing/{fakeSession,fakeCodex,fakeAcp}` (Claude, Codex, agy)

| 명령 | 용도 |
|---|---|
| `npm run typecheck` | 타입 검사 |
| `npm test` | 전체 테스트 |
| `npx vitest run <파일 경로>` | 일부 테스트 |
| `npm run build` | 빌드 (`app/out/`) |

- `AGENTSPACE_HEADLESS=1`은 창만 숨김. 실제 userData를 쓰고 모든 에이전트 CLI를 시작함
- 단일 실행 잠금이 없어, 실행 중인 앱과 함께 띄우면 `agentspace.json`을 서로 덮어씀
