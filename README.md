# AgentSpace

AgentSpace는 에이전트를 중심으로 한 개발 영역(작업 공간)입니다. Claude Code 에이전트를 프로젝트(폴더)별로 여러 개 띄워 대화하며 일을 시키고, 에이전트가 한 파일 작업을 한곳에서 확인합니다.

- 프로젝트마다 에이전트를 여러 개 실행하고 대화
- 에이전트의 파일 생성·수정·제거를 로그와 파일 디렉토리로 확인, 파일 보기·편집
- 계정 사용량 한도에 도달하면 다음 계정으로 자동 전환, 초기화되면 작업 자동 재개

## 설치

### 설치 프로그램 (Windows x64)

저장소에서 설치 프로그램을 빌드합니다.

```
npm install
npm run dist
```

생성된 `dist/AgentSpace-Setup-0.1.0.exe`를 실행하면 설치 경로를 선택해 전체 사용자용으로 설치합니다(관리자 권한 필요).

### 소스에서 바로 실행

`AgentSpace.bat`을 더블클릭하면 필요한 설치·빌드를 자동으로 진행하고 앱을 실행합니다.

## 사전 준비

- Node.js 22.12 이상 또는 24.x, npm
- 별도의 `claude` CLI 설치는 필요 없습니다. 계정 로그인(`claude auth login`, 계정별 `CLAUDE_CONFIG_DIR`)과 에이전트 실행에 Agent SDK에 포함된 `claude` 바이너리를 씁니다.
- 번들이 없을 때만 `~/.local/bin`, PATH 순으로 찾습니다.

## 사용법

### 프로젝트와 에이전트

- 프로젝트(폴더)를 등록하면 해당 프로젝트의 에이전트 목록, 로그, 파일 디렉토리가 표시됩니다.
- 프로젝트 하나에서 에이전트를 여러 개 실행할 수 있습니다.
- 중앙 영역에서 에이전트 대화와 파일 보기·편집을 탭으로 전환합니다.

### 계정과 사용량 한도

- Claude 구독 계정을 여러 개 등록할 수 있습니다.
- 한도에 도달하면 등록 순서대로 다음 계정으로 전환하며, 대화 문맥은 그대로 이어집니다.
- 모든 계정이 소진되면 가장 빠른 초기화 시각까지 기다린 뒤 작업을 재개합니다.
- 자동 전환과 자동 재개는 설정에서 각각 켜고 끌 수 있습니다.

### 데이터 저장 위치

앱 데이터(프로젝트 목록, 에이전트 대화, 로그, 계정 폴더)는 Electron `userData` 아래에 저장하며 프로젝트 폴더에는 쓰지 않습니다.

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

기여할 때는 `npm run typecheck`와 `npm test`를 통과시키고, 커밋 메시지는 [source/git-commit-message-convention.md](source/git-commit-message-convention.md)를 따릅니다.

## 구조

| 경로 | 내용 |
|---|---|
| `src/core/` | Electron과 무관한 순수 로직(한도 상태머신, 계정 순서 선택, 경로 검증, SDK 메시지 변환)과 테스트 |
| `src/main/` | 메인 프로세스(저장소, 계정, 에이전트 매니저, 파일 서비스, IPC) |
| `src/preload/` | contextBridge로 `window.api` 노출 |
| `src/renderer/` | React UI |
| `src/shared/` | 공용 타입·IPC 계약 |

## 라이선스

미지정
