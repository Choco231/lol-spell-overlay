# 롤 스펠 체크 오버레이

League of Legends 상대 소환사 주문 쿨타임을 추적·공유하는 Windows Electron 오버레이입니다.

<p align="center">
  <img src="docs/overlay-preview.png" alt="오버레이 실행 화면" width="154">
</p>

## 주요 기능

- **라이엇 로컬 API (`127.0.0.1:2999`, 선택)** — 상대 스펠, 쿨감신(+10/+20), 강화 텔(240초), 칼바람(ARAM) 자동 종료 지원. 끄면 수동으로 설정합니다.
- **로컬 OCR 툴팁 판별 (0원)** — `Tab` 스펠 툴팁의 쿨타임 숫자로 **우통(+18), 쿨감신(원딜 퀘스트 7번 슬롯 포함), TOP 강화 텔**을 구분해 타이머에 소급 반영합니다.
- **팀 실시간 동기화** — 같은 방 번호(`team1`~`team3`)끼리 쿨타임 공유.

| 항목 | 🆓 완전 무료 클릭 | 🤖 AI 채팅 판독 |
|---|---|---|
| **비용 / API 키** | 무료 · 키 불필요 | OpenAI / Gemini 키 필요 |
| **감지 방식** | `Tab+좌클릭` 좌표로 즉시 매핑 | `Tab+좌클릭` 채팅창 스샷 판독 |
| **판정 규칙** | 기본 **5초 내 2번** (쿨 3초 진행 · 1번 즉시 가능) | 1번은 `'사용'` 필수 · **5초 내 2번** 시 +10초 보정 |
| **팀원 핑 · 탑 퀘스트 텔** | 수동 | 채팅창 최근 7분 스펠 · 탑 퀘스트 텔 자동 반영 |
| **우통 · 쿨감신 · 강화텔** | 전 구간 로컬 OCR (라이엇 API 꺼도 동작) | 전 구간 로컬 OCR (+0~10분 미인식 시 AI 백업) |

---

## 설정 화면

<table>
  <tr>
    <td align="center"><b>완전 무료 클릭</b></td>
    <td align="center"><b>AI 채팅 판독</b></td>
  </tr>
  <tr>
    <td><img src="docs/settings-basic-free.png" alt="무료 클릭 설정" width="380"></td>
    <td><img src="docs/settings-basic-ai.png" alt="AI 채팅 판독 설정" width="380"></td>
  </tr>
</table>

<details>
<summary><b>⚙ 고급 설정 보기</b></summary>
<br>
<p align="center">
  <img src="docs/settings-advanced.png" alt="고급 설정" width="480">
</p>
</details>

---

## 설치 및 실행 (Windows)

1. `Code` → `Download ZIP` 후 압축 해제

![GitHub ZIP 다운로드 방법](docs/download-zip-guide.png)

2. 최초 1회 실행 (Node.js · Electron 자동 설치):
```text
설치_및_실행.cmd
```

3. 이후 실행:
```text
클라이언트_실행.cmd
```

개발 실행: `npm.cmd install` → `npm.cmd start`

---

## 초기 설정

1. 오버레이 상단 `⚙` 클릭 → **무료 클릭** 또는 **AI 채팅 판독** 선택
2. **화면 영역 지정** 버튼 클릭 후 영역 드래그 (`5초 후 선택`은 5초 뒤 화면 자동 고정)
   - 무료 모드: `Tab 적 스펠 영역 (5×2)` + `스펠 툴팁 영역`
   - AI 모드: API 키 입력 + `채팅창 영역` + `스펠 툴팁 영역` (롤 채팅 타임스탬프 켜기 권장)
3. **`설정 저장`** 클릭

---

## 기본 조작

```text
[●상태 · 투명도]                 [⚙] [🔓]

TOP  [쿨감신] [우통] [강화텔]    [스펠] [스펠]
JUG  [쿨감신] [우통]             [스펠] [TOP 퀘스트 텔]
MID  [쿨감신] [우통]             [스펠] [스펠]
ADC  [쿨감신] [우통]             [스펠] [스펠]
SUP  [쿨감신] [우통]             [스펠] [스펠]
```

- **상태 불빛 (`●`)**: 회색(대기) · 초록(인게임) · 빨강(판독 중)
- **스펠 좌클릭 / 휠**: 쿨타임 시작·취소 / ±5초 조절
- **상단 드래그**: 위치 이동 (`Ctrl + Shift + R` 초기화)
- **잠금 (`🔓`/`🔒`) 더블클릭**: 우클릭 잠금·해제 (우클릭 → 설정/닫기)

---

## 참고

- 롤 화면 모드는 **테두리 없음** 또는 **창 모드** 권장
- 동기화 서버 직접 구축: [docs/AWS_LIGHTSAIL_SETUP.md](docs/AWS_LIGHTSAIL_SETUP.md)
- `electron.exe` 누락 시 `설치_및_실행.cmd` 재실행
- 설정·API 키는 `%LOCALAPPDATA%\lol-spell-overlay\user-settings.json`에 로컬 저장됩니다.
- Riot 공식 앱이 아니며 사용 책임은 사용자에게 있습니다.
