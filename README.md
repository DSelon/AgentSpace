# AgentSpace

Claude Code 에이전트를 프로젝트(폴더)별로 여러 개 띄워 두고, 파일 작업 현황을 한눈에 보며, 계정 사용량 한도(전환/대기/재개)를 자동 처리하는 Electron 데스크톱 앱. 요구사항은 `docs/REQUIREMENTS.md`.

## 빠른 실행

`AgentSpace.bat`을 더블클릭하면 필요한 설치·빌드를 자동으로 하고 앱을 실행한다.

## 사전 준비

- Node.js 22.12 이상(또는 24.x), npm
- `claude` CLI가 PATH에 있어야 계정 로그인 버튼이 동작한다(`claude auth login`을 계정별 `CLAUDE_CONFIG_DIR`로 실행). 에이전트 실행 자체는 Agent SDK에 포함된 바이너리를 쓴다.

## 명령어

```
npm install        # 의존성 설치(버전은 package.json에 고정)
npm run typecheck  # 타입 검사
npm test           # 단위 테스트(vitest, 순수 로직)
npm run dev        # 개발 실행(창이 열림)
npm run build      # 빌드(out/)
npm start          # 빌드 결과 미리보기 실행
```

## 화면 스타일

설정(톱니바퀴) → 스타일에서 기본·심플·화려·게임·투박을 즉시 전환한다. 테마(시스템/라이트/다크)와 조합되며 선택은 저장된다. 색은 `src/renderer/theme.css`, 모양 토큰은 `styles.css` 상단에서 정의한다.

## 구조

- `src/core/` Electron과 무관한 순수 로직(한도 상태머신, 계정 순서 선택, 경로 검증, SDK 메시지 변환) + 테스트
- `src/main/` 메인 프로세스(저장소, 계정, 에이전트 매니저, 파일 서비스, IPC)
- `src/preload/` contextBridge로 `window.api` 노출
- `src/renderer/` React UI
- `src/shared/` 공용 타입/IPC 계약

앱 데이터(프로젝트 목록, 에이전트 대화, 활동 로그, 계정 폴더)는 Electron `userData` 아래에 저장하며 프로젝트 폴더에는 쓰지 않는다.
