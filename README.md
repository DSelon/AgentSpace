# AgentSpace

AgentSpace는 Claude Code 에이전트를 여러 개 띄워 일을 시키는 데스크톱 앱입니다. 에이전트를 중심으로 한 개발 공간을 목표로 합니다.

- 프로젝트 폴더마다 에이전트를 여러 개 실행하고, 대화로 작업을 지시합니다.
- 에이전트가 작업한 파일을 앱 안에서 바로 확인하고 편집합니다.
- 구독 계정을 여러 개 등록해 두면, 사용량 한도에 도달할 때 다음 계정으로 자동 전환합니다.

## 사전 준비

- Node.js 22.12 이상 또는 24.x, npm
- `claude` CLI는 따로 설치하지 않아도 됩니다. Agent SDK에 포함된 `claude` 바이너리로 계정 로그인(`claude auth login`, 계정별 `CLAUDE_CONFIG_DIR`)과 에이전트 실행을 처리합니다.
- SDK에 바이너리가 없을 때만 `~/.local/bin`, PATH 순으로 찾습니다.

## 설치

일반 사용자는 설치 프로그램을, 코드를 고치며 쓰려면 소스 실행을 권장합니다.

### 설치 프로그램 (Windows x64)

저장소에서 설치 프로그램을 빌드합니다.

```bash
npm install
npm run dist
```

생성된 `dist/AgentSpace-Setup-<버전>.exe`를 실행합니다. 설치 경로를 선택할 수 있고, 전체 사용자용으로 설치하므로 관리자 권한이 필요합니다.

### 소스에서 바로 실행

`AgentSpace.bat`을 더블클릭합니다. 필요한 설치와 빌드를 자동으로 진행한 뒤 앱을 실행합니다.

## 사용법

### 프로젝트와 에이전트

- 프로젝트 폴더를 등록하면 에이전트 목록, 로그, 파일 목록이 표시됩니다.
- 프로젝트 하나에서 에이전트를 여러 개 실행할 수 있습니다.
- 중앙 영역의 탭으로 에이전트 대화와 파일 보기·편집을 전환합니다.

### 계정과 사용량 한도

- Claude 구독 계정을 여러 개 등록할 수 있습니다.
- 한도에 도달하면 등록 순서대로 다음 계정으로 전환합니다. 대화 문맥은 그대로 이어집니다.
- 모든 계정이 소진되면 가장 빠른 초기화 시각까지 기다린 뒤 작업을 재개합니다.
- 자동 전환과 자동 재개는 설정에서 각각 켜고 끌 수 있습니다.

### 데이터 저장 위치

- 프로젝트 목록, 에이전트 대화, 로그, 계정 폴더는 Electron `userData` 아래에 저장합니다.
- 프로젝트 폴더에는 아무것도 쓰지 않습니다.

## 개발

| 명령 | 설명 |
|---|---|
| `npm install` | 의존성 설치(버전은 package.json에 고정) |
| `npm run dev` | 개발 실행 |
| `npm run typecheck` | 타입 검사 |
| `npm test` | 단위 테스트(vitest) |
| `npm run build` | 빌드(`out/`) |
| `npm start` | 빌드 결과 미리보기 실행 |
| `npm run dist` | Windows NSIS 설치 프로그램 생성(`dist/`) |

### 기여

- `npm run typecheck`와 `npm test`를 통과시킵니다.
- 커밋 메시지는 [source/git-commit-message-convention.md](source/git-commit-message-convention.md)를 따릅니다.

## 구조

| 경로 | 내용 |
|---|---|
| `src/core/` | Electron과 무관한 순수 로직(한도 상태머신, 계정 선택, 경로 검증 등)과 테스트 |
| `src/main/` | 메인 프로세스(저장소, 계정, 에이전트 매니저, 파일 서비스, IPC) |
| `src/preload/` | contextBridge로 `window.api` 노출 |
| `src/renderer/` | React UI |
| `src/shared/` | 공용 타입·IPC 계약 |

## 라이선스

미지정
