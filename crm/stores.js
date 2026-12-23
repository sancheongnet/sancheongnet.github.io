/**
 * 산엔청 공용 CRM — 업체별 기본 정보 (2026-12-23, 산엔청쇼핑몰 확인 기준)
 *
 * · 상호명 · 보내는 분(대표자) · 연락처 · 주소 · 기본 상품 목록을 업체별로 미리 넣어 둔다.
 * · 주소를 바꿀 때는  index.html?store=dugok  또는  dugok.html / jaemeori.html 로 들어온다.
 * · 여기 적힌 값은 "처음 깨끗한 빈 상태(주문 0건 · 고객 0명)"의 기본값이다.
 *   이미 저장된 내용이 있으면 그 저장값(또는 공용 DB 값)이 우선한다.
 * · 실제 키·비밀번호 같은 비밀은 이 파일에 넣지 않는다 (cloud-config.js 참고).
 */
(function () {
  'use strict';

  var STORES = {
    // ── 두곡양조장 ──────────────────────────────────────────────
    dugok: {
      id: 'dugok',
      label: '두곡양조장',            // 화면에 보여 줄 상호명
      region: '경남 산청 · 신등면',     // 상호 헤더에 작게 보여 줄 지역 표기
      tagline: '주문 · 고객 · 택배 통합관리', // 상호 아래 부제
      shopName: '두곡양조장',         // 가게 이름 (문자 머리말 [ ] 안)
      shopSender: '남상해',           // 대표자 / 보내는 분 (문자 서명 '- 남상해 드림')
      ownerName: '남상해',
      phone: '010-7738-3274',         // 업체 대표 연락처
      address: '경남 산청군 신등면 신등가회로114번길 97-9',
      brandMark: '杜谷',              // 사이드바·로그인 화면 로고 글자
      orderPrefix: 'DG',              // 주문번호 앞자리 (DG-2612-001)
      visitChannel: '양조장 방문',     // ‘유입 경로’에 들어갈 방문 구분
      placeWord: '양조장',             // 문자 문구에 쓰는 장소 이름
      pageTitle: '두곡양조장 — 고객관리 & 택배',
      products: [
        { id: 'p1', name: '두곡 생막걸리 (750ml × 3병)', price: 18000 },
        { id: 'p2', name: '두곡 생막걸리 박스 (750ml × 6병)', price: 34000 },
        { id: 'p3', name: '두곡 프리미엄 숙성막걸리 (500ml × 2병)', price: 28000 },
        { id: 'p4', name: '두곡 명절 선물세트 (생막걸리+도자기잔)', price: 54000 },
        { id: 'p5', name: '두곡 찹쌀 동동주 (750ml × 2병)', price: 22000 },
        { id: 'p6', name: '천연발효식초 (산엔청)', price: 12000 },
        { id: 'p7', name: '천연발효딸기식초 (산엔청)', price: 12000 }
      ]
    },

    // ── 재머리농원 ──────────────────────────────────────────────
    jaemeori: {
      id: 'jaemeori',
      label: '재머리농원',
      region: '경남 산청',              // 상호 헤더에 작게 보여 줄 지역 표기
      tagline: '주문 · 고객 · 택배 통합관리', // 상호 아래 부제
      shopName: '재머리농원',
      shopSender: '김영호',
      ownerName: '김영호',
      phone: '010-3791-7660',
      address: '',                    // 주소는 사장님이 [설정]에서 직접 입력
      brandMark: '재머',
      orderPrefix: 'JM',
      visitChannel: '농원 방문',
      placeWord: '농원',
      pageTitle: '재머리농원 — 고객관리 & 택배',
      products: [
        { id: 'j1', name: '도라지진액 조청 560g × 2병', price: 67000 },
        { id: 'j2', name: '초고농축 도라지 진액조청 골드 280g × 2병', price: 88000 },
        { id: 'j3', name: '도라지진액 조청 스틱', price: 39000 },
        { id: 'j4', name: '초고농축 도라지 진액 스틱', price: 48000 }
      ]
    }
  };

  window.SANENCHEONG_STORES = STORES;

  /** 주소(또는 window.__PRESET_STORE__)에서 이 화면의 업체 id를 고른다. 없으면 'dugok'. */
  window.SANENCHEONG_RESOLVE_STORE_ID = function () {
    try {
      var q = new URLSearchParams(window.location.search).get('store');
      if (q && STORES[q]) return q;
    } catch (e) { /* ignore */ }
    if (typeof window.__PRESET_STORE__ === 'string' && STORES[window.__PRESET_STORE__]) {
      return window.__PRESET_STORE__;
    }
    return 'dugok';
  };
})();
