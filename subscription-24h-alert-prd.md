# 제품 요구사항 문서(PRD) — Subscription 24h Alert

## 1) 배경 & 문제 정의
- 다양한 구독(OTT, 클라우드, 소프트웨어 등)의 **만료/갱신 시점**을 놓치지 않도록, **만료 24시간 전**에 알림을 주는 초경량 웹 앱이 필요.
- 서버 없이 **브라우저만으로** 동작해야 하고, 데이터는 **localStorage**에 보관.
- 사용자는 **서비스명/기간(종료일 또는 주기)/금액**을 입력하고, 목록/검색/정렬을 통해 비용을 관리하고 싶다.

## 2) 목표 & 비목표
### 목표
- **구독 항목 관리**: 추가/편집/삭제.
- **알림**: 각 구독의 **만료 24시간 전** 브라우저 알림(가능 시 PWA+SW로 보조).
- **정렬/필터/검색**: 만료 임박/가격/주기/서비스명.
- **집계**: 월 예상 지출(주기 환산), 연 지출 추정.
- **오프라인 우선**, 데이터 **localStorage** 영구 저장.
- 설치형 **PWA(선택)** 지원.

### 비목표
- 멀티 디바이스 동기화, 서버 푸시(FCM/APNS), 사용자 계정/로그인은 범위 외.

## 3) 핵심 사용자 시나리오
1. 사용자는 “넷플릭스 / 월간 / 13,500원 / 다음 갱신일 2025-11-15”를 추가한다 → 앱이 **2025-11-14 00:00**에 알림을 예약.
2. 목록에서 **만료 임박(7일 이내)**만 필터링해 해지/연장 결정을 한다.
3. 월간/연간 구독들의 **월 환산 합계**를 보고 예산을 조정한다.
4. 새 기기에서도(동기화 없이) **JSON로 내보낸 데이터**를 가져와 복원한다.

## 4) 기능 범위

### 4.1 데이터 모델
```ts
type BillingCycle = 'one_time'|'weekly'|'monthly'|'quarterly'|'yearly'|'custom_days';
type Currency = 'KRW'|'USD'|'JPY'|'EUR'; // 확장 가능

Subscription {
  id: string;                // uuid
  serviceName: string;       // 예: Netflix
  amount: number;            // 금액(원화 기본)
  currency: Currency;        // 기본 KRW
  cycle: BillingCycle;       // 주기
  customDays?: number;       // cycle이 custom_days일 때만
  startDate?: number;        // epoch ms (선택)
  nextRenewalDate: number;   // epoch ms (필수) — “다음 갱신/만료일”
  isAutoRenew: boolean;      // 자동 갱신 여부
  notify24h: boolean;        // 24시간 전 알림 사용(기본 on)
  tags: string[];            // 예: ['영상','업무']
  notes?: string;            // 메모
  createdAt: number;
  updatedAt: number;
  lastNotifiedAt?: number;   // 마지막 알림 시각
}
```

### 4.2 저장소(localStorage) 스키마
```ts
localStorage['subs.alert.v1'] = JSON.stringify({
  version: 1,
  subscriptions: Subscription[],
  userPrefs: {
    currency: Currency,      // 기본 표시 통화 (환율 기능은 비범위, 단일 통화 가정)
    listSort: { key: 'nextRenewalDate'|'amount'|'serviceName', order: 'asc'|'desc' },
    filters: { tags?: string[], cycle?: BillingCycle[], onlyImminent?: boolean }, // 임박=7일
    hideAutoRenew?: boolean,
    theme: 'light'|'dark'|'system'
  }
})
```
- **버전 마이그레이션** 로직 포함(실패 시 백업 키 `subs.alert.backup.YYYYMMDD` 저장 후 안내).

### 4.3 CRUD & 리스트
- **추가/편집/삭제**: 인라인 폼 또는 모달. 다음 갱신일 필수 입력.
- **정렬**: 다음 갱신일/금액/서비스명.
- **필터**: 임박(7일), 자동갱신 숨기기, 태그/주기.
- **검색**: 서비스명/메모 부분 일치.

### 4.4 알림(24시간 전)
- **기본 방식**: Web Notifications API(+ 권한). 앱 탭이 열려 있으면 `setTimeout`/`setInterval` 기반 스케줄링.
- **재스케줄**: 앱 로드시 모든 항목에 대해 `reminderTime = nextRenewalDate - 24h` 재계산 → 미래 시간만 예약.
- **자동 갱신 처리**: `isAutoRenew=true` 인 항목에서 갱신일이 지나면 `nextRenewalDate`를 주기에 맞게 **자동 롤오버**(예: monthly → +1달)하고 다음 알림 재등록.
- **닫힌 탭 한계**: 서비스워커 없이 정확 타이밍 보장 불가.  
  - 선택 기능: **PWA + Service Worker** 설치 시, `periodicSync` 또는 `setTimeout` 대체 폴백(지원 브라우저 한정)으로 보조.  
  - 앱이 열릴 때 **지난 알림 미도달 요약 배너** 표시(“지난 24h 내 임박/만료 항목 3건”).
- **알림 UX**: 제목=서비스명, 본문=`내일 00:00에 갱신(13,500원)`, 클릭 시 해당 카드로 스크롤/하이라이트.

### 4.5 주기 계산 로직
- `nextDate = advance(date, cycle)`  
  - weekly: +7일, monthly: +1개월(말일 보정: JS Date 기준), quarterly: +3개월, yearly: +1년, custom_days: +N일.
- **말일 보정**: 1월 31일 +1개월 → 2월 말일로 보정.
- **주기 변경 시**: 사용자가 cycle 수정하면 `nextRenewalDate`를 즉시 재산출(확인 모달).

### 4.6 집계/지표
- **월 환산 비용**: 주기별 환산 규칙  
  - weekly × 52/12, monthly × 1, quarterly × 1/3, yearly × 1/12, custom_days × (30 / N) 근사.  
- **대시보드**: 이번 달 예상 지출, 다음 30일 만료 수, 자동갱신 비율, 태그별 지출.

### 4.7 가져오기/내보내기
- **내보내기**: JSON 파일 다운로드.
- **가져오기**: JSON 업로드 → 병합/덮어쓰기 옵션.

### 4.8 접근성/키보드 UX
- **Ctrl/⌘+K**: 커맨드 팔레트(“새 구독 추가”, “임박 필터”, “정렬: 금액↓” 등).
- **단축키**: `A` 추가, `E` 편집, `Del` 삭제, `F` 필터 토글, `/` 검색 포커스.
- **ARIA 라벨링** & 포커스 트래핑, 토스트는 스크린리더 친화 문구.

## 5) UI/UX 개요
- **레이아웃**: 상단 바(검색/정렬/필터/“+추가”), 좌측(태그·주기 필터), 우측(카드 리스트).
- **카드 정보**: 서비스명, 금액(통화), 주기, **다음 갱신일(남은D-day)**, 자동갱신 여부, 태그, 메모.  
  - 상태 색: **임박(≤7일)** 강조, **오늘/만료** 경고.
- **설정**: 기본 통화, 임박 기준일(기본 7일), 테마, PWA 설치 안내.

## 6) 기술 설계(요약)

### 6.1 프런트(HTML/CSS/JS; 백엔드 없음)
- **모듈**  
  - `storage.js`: get/set, 스키마 검증, 버전 마이그레이션, 백업.
  - `scheduler.js`: 알림 권한/스케줄(등록/해제/재스케줄), 가시성 변화 대응(`visibilitychange`).
  - `date.js`: 주기 advance, 말일 보정, D-day 계산.
  - `compute.js`: 월 환산/통계.
  - `ui/*`: 리스트 렌더, 폼, 필터/정렬, 커맨드 팔레트, 토스트.
- **알림 권한 흐름**: 온보딩에서 목적·제약 설명 → “권한 허용” 버튼 → 허용 시 즉시 임박 알림 등록.
- **퍼포먼스**: 2,000건까지 부드러운 스크롤(가상 스크롤 불필요), 렌더 최소화.

### 6.2 PWA(선택)
- `manifest.json`, `service-worker.js`  
  - 캐시 전략: 정적 리소스 Cache-First.  
  - (옵션) `periodicSync`로 임박 체크(지원 시). 미지원 브라우저는 무시(우아한 강등).

## 7) 경계 사례 & 규칙
- **시간대/서머타임**: 날짜 비교는 **UTC 기준 epoch**로 처리, 화면 표시는 **로컬 TZ**.
- **이미 지난 nextRenewalDate**로 입력: 저장 시 “즉시 알림/롤오버” 선택 모달.
- **자동 갱신 안 함(one_time)**: 알림 후 롤오버 없음, 만료 상태로 유지.
- **중복 서비스명** 허용(계정/플랜이 다른 경우). 검색으로 구분.

## 8) 비기능 요구사항(NFR)
- **오프라인** 완전 동작, 알림은 기능 감지 후 폴백.
- **보안/프라이버시**: 데이터는 브라우저 로컬에만 저장.
- **성능**: 초기 로드 < 1s(500건), 입력/편집 반응 < 50ms.
- **브라우저 지원**: 최신 Chrome/Edge/Safari/Firefox(알림/Periodic Sync는 기능 감지).

## 9) 수용 기준(Acceptance Criteria)
- **24h 알림 등록**
  - Given `nextRenewalDate = 2025-12-10 00:00`  
  - When 항목 저장 & 권한 허용  
  - Then `2025-12-09 00:00`에 브라우저 알림이 표시된다(탭 열림 시 보장).
- **자동 롤오버**
  - Given monthly 자동갱신 항목이 `2025-12-10`에 도달  
  - When 앱이 열려 있거나 다음 실행 시  
  - Then `nextRenewalDate`가 `2026-01-10`으로 갱신되고 새 24h 알림이 예약된다.
- **임박 필터**
  - Given 임박 기준 7일  
  - When 필터 적용  
  - Then `nextRenewalDate ≤ 오늘+7일` 항목만 표시된다.
- **집계 정확도**
  - Given 연간 120,000원 항목 1개  
  - Then 월 환산에 10,000원이 집계된다(1/12).

## 10) 테스트 전략
- **단위**: 날짜 advance/말일 보정, 24h 알림시각 계산, 월 환산, 스토리지 마이그레이션.
- **통합**: CRUD→스케줄→재시작 후 재스케줄 확인.
- **E2E(수동)**: 권한 요청 흐름, 임박 필터, 자동 롤오버, 내보내기/가져오기.
- **접근성**: 키보드 조작, ARIA 라벨, 대비 검사.

## 11) 릴리즈 플랜
- **v0.1**: CRUD, 정렬/검색/필터(임박), 24h 알림(포그라운드), 월 환산.
- **v0.2**: PWA 설치, 지난 알림 요약 배너, 자동 롤오버 강화, JSON 가져오기/내보내기.
- **v0.3**: 태그/대시보드 고급 통계, 커맨드 팔레트, 다크 모드.
- **v0.4**: 다국어/다통화 표시 옵션(환율은 비범위), 접근성 개선.

## 12) 리스크 & 완화
- **닫힌 탭 알림 한계**: 정확한 24h 타이밍 미보장 → PWA+SW 보조, 앱 진입 시 요약 배너, 중요 항목엔 캘린더(.ics) 내보내기 제공(선택).
- **날짜 계산 오류**: 말일 보정/서머타임 → UTC 내부 처리 + e2e 테스트.
- **로컬 용량/손상**: 내보내기 권장, 백업 키 생성, 파싱 실패 시 복구 안내.

---

요청하시면 곧바로 사용할 수 있는 **`index.html` + `main.js`** 스켈레톤도 만들어 드리겠습니다.
