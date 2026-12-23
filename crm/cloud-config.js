/**
 * 산엔청 공용 CRM — 공용 DB(수파베이스 Supabase) 연결 설정
 * ============================================================
 *
 * 지금은 아래 두 값이 비어 있습니다.
 *   · 비어 있으면 앱은 「공용 DB 연결 전 · 이 기기 임시 테스트 모드」로만 동작하고
 *     바깥 인터넷으로 나가는 요청이 하나도 없습니다. (카톡으로 받은 사람이 열어도 안전)
 *   · 값을 채우면 로그인 화면과 실시간 동기화가 켜집니다.
 *
 * 채우는 방법은 같은 폴더의 SETUP_KO.md 2단계를 그대로 따라 하세요.
 *   1) supabase.com 에서 무료 프로젝트를 만든다
 *   2) Project Settings → API 에서  Project URL  과  anon public 키  두 개를 복사한다
 *   3) 아래 따옴표 안에 붙여 넣고 저장한다
 *
 * ⚠️ 꼭 지켜 주세요
 *   · SUPABASE_ANON_KEY 에는  "anon public" 이라고 적힌 공개용 키만 넣습니다.
 *     "service_role" 이라고 적힌 비밀 키는 절대 넣지 마세요. (그 키는 모든 업체 데이터를 열 수 있습니다)
 *   · 고객 개인정보를 지키는 일은  supabase_schema.sql 의 RLS(줄마다 접근 권한 검사)가 맡습니다.
 *   · 이 파일은 GitHub Pages에 공개될 수 있는 파일입니다. 공개돼도 괜찮은 값만 적으세요.
 */
window.SANENCHEONG_CLOUD_CONFIG = {
  // 예: 'https://abcdefghijklmn.supabase.co'  (맨 끝 '/' 는 없어도 됩니다)
  SUPABASE_URL: 'https://dbaxkcvecwzcrskvukom.supabase.co',

  // 예: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...'  (anon public 키)
  SUPABASE_ANON_KEY: 'sb_publishable_sCxdhUVY-zoHktlV_yw94Q_8uV5VHaI',

  // (선택) 직원이 이메일 대신 '아이디'만 입력하게 하고 싶을 때만 적으세요.
  // 예: 'sanencheong.kr' 이라고 적으면  직원이 'dugok1' 만 입력해도  dugok1@sanencheong.kr 로 로그인합니다.
  // 비워 두면 직원은 이메일 주소 전체(예: dugok1@naver.com)를 입력합니다.
  LOGIN_ID_DOMAIN: 'sanencheong.kr',

  // 수파베이스 공식 자바스크립트 모듈 주소 (위 값이 채워졌을 때만 불러옵니다)
  SDK_URL: 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js'
};
