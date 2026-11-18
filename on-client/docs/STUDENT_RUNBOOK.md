# sj케셰브 ZTNA & XDR 보안 에이전트 실행 설명서

## 1. 프로젝트 개요 및 지원 환경
* **목적:** 제로 트러스트(ZTNA) 기반 접근 제어 상태, XDR 경보, AI 분석 결과 및 오픈소스 취약점 점검 상태를 시각화하는 보안 에이전트 대시보드
* **작성자 (Agent):** sj케셰브
* **필요 프로그램 및 확인된 버전:** 
  * Node.js (v18.x 이상 권장, 실제 확인 버전: [본인의 Node.js 버전 입력, 예: v18.17.1])
  * npm (v9.x 이상)
  * 브라우저: Google Chrome (최신 버전)
  * 터미널: Windows PowerShell

## 2. 폴더 구조 및 실행 절차
### 폴더 구조 (주요 파일)
```text
/ (프로젝트 루트)
├── public/
│   ├── app.js (학생 구현 프론트엔드 로직)
│   └── index.html (에이전트 뷰)
├── docs/
│   └── STUDENT_RUNBOOK.md (본 문서)
├── package.json
└── .env (API 키 및 비밀 설정값 - 저장소 제출 제외)