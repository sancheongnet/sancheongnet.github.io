/**
 * 산엔청 공용 CRM — 공용 DB(수파베이스 Supabase) 로그인 · 실시간 동기화 어댑터
 * ==========================================================================
 *
 * 하는 일
 *   1) cloud-config.js 에 주소·공개 키가 "실제로 쓰여 있을 때만" 공식 모듈(@supabase/supabase-js)을 불러온다.
 *      두 값이 비어 있으면 이 파일은 아무 요청도 만들지 않는다. (외부 요청 0건 · 콘솔 에러 0건)
 *   2) 로그인/로그아웃/로그인 유지 (Supabase Auth · persistSession)
 *   3) 로그인한 계정이 어느 업체 소속인지 crm_store_members 표에서 확인한다.
 *      → 소속 업체가 아니면 화면 주인(store)과 달라 안내 후 해당 업체 주소로 이동시킨다.
 *      → 진짜 데이터 접근 차단은 DB의 RLS(줄마다 권한 검사)가 맡는다. (supabase_schema.sql)
 *   4) 주문(crm_orders) · 고객(crm_customers) · 설정(crm_settings)을 "행(row) 단위"로 주고받는다.
 *      - 직원 3명이 동시에 서로 다른 주문을 넣어도 서로 덮어쓰지 않는다.
 *      - Realtime(postgres_changes) 구독으로 다른 폰·PC의 변경을 바로 받는다.
 *   5) 저장할 때마다 현재 상태와 "마지막으로 공용 DB에 반영된 상태"를 비교해 바뀐 행만 올린다.
 *      인터넷이 끊기면 "오프라인 · 대기" 상태로 멈췄다가 연결되면 다시 올린다.
 *
 * 테이블 (supabase_schema.sql 참고)
 *   crm_store_members ( user_id, store_id, display_name, role )
 *   crm_orders   ( store_id, id, data jsonb, updated_at )
 *   crm_customers( store_id, id, data jsonb, updated_at )
 *   crm_settings ( store_id, data jsonb { settings, products }, updated_at )
 */
(function () {
  'use strict';

  var CFG = Object.assign({
    SUPABASE_URL: '',
    SUPABASE_ANON_KEY: '',
    LOGIN_ID_DOMAIN: '',
    SDK_URL: 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js'
  }, window.SANENCHEONG_CLOUD_CONFIG || {});

  var cleanUrl = String(CFG.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  var cleanKey = String(CFG.SUPABASE_ANON_KEY || '').trim();
  // 주소는 https://<프로젝트>.supabase.co 꼴, 키는 충분히 긴 문자열일 때만 "설정됨"으로 본다.
  var configured = /^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/i.test(cleanUrl) && cleanKey.length >= 20;

  var client = null;
  var sdkPromise = null;
  var session = null;
  var member = null;            // { user_id, store_id, display_name, role }
  var storeHooks = null;        // { getLocal, applyPulled, applyRemote }
  var activeStoreId = null;
  var channel = null;
  var status = 'local';         // local | syncing | online | offline
  var synced = false;           // 최초 pull 이 성공했는지
  var pendingWhileUnsynced = false;
  var shadow = { orders: new Map(), customers: new Map(), settings: '' }; // id -> JSON 문자열
  var pushing = false;
  var pushAgain = false;
  var pushTimer = null;
  var retryTimer = null;
  var listeners = { status: [], auth: [], remote: [] };

  // ───────────────────────── 이벤트 · 상태 ─────────────────────────
  function on(evt, fn) {
    if (listeners[evt] && typeof fn === 'function') listeners[evt].push(fn);
  }
  function emit(evt, payload) {
    (listeners[evt] || []).forEach(function (fn) {
      try { fn(payload); } catch (e) { /* ignore listener error */ }
    });
  }
  function setStatus(next) {
    if (status === next) return;
    status = next;
    emit('status', status);
  }
  function statusText() {
    if (status === 'online') return '실시간 연결됨';
    if (status === 'syncing') return '동기화 중...';
    if (status === 'offline') return '오프라인 · 대기';
    return 'DB 연결 전(기기 저장)';
  }

  // ───────────────────────── 모듈 로드 (설정된 경우에만) ─────────────────────────
  function loadSdk() {
    if (window.supabase && typeof window.supabase.createClient === 'function') {
      return Promise.resolve(window.supabase);
    }
    if (sdkPromise) return sdkPromise;
    sdkPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = CFG.SDK_URL;
      s.async = true;
      s.onload = function () {
        if (window.supabase && typeof window.supabase.createClient === 'function') resolve(window.supabase);
        else reject(new Error('공용 DB 모듈을 불러왔지만 초기화하지 못했습니다. 잠시 후 다시 시도해 주세요.'));
      };
      s.onerror = function () {
        sdkPromise = null;
        reject(new Error('인터넷에 연결되지 않아 공용 DB 모듈을 불러오지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.'));
      };
      document.head.appendChild(s);
    });
    return sdkPromise;
  }

  function ensureClient() {
    if (client) return Promise.resolve(client);
    return loadSdk().then(function (sdk) {
      client = sdk.createClient(cleanUrl, cleanKey, {
        auth: {
          persistSession: true,        // 새로고침·다시 열어도 로그인 유지
          autoRefreshToken: true,
          detectSessionInUrl: false,
          storageKey: 'sanencheong_crm_auth_v1'
        },
        realtime: { params: { eventsPerSecond: 5 } }
      });
      return client;
    });
  }

  // ───────────────────────── 로그인 도우미 ─────────────────────────
  function normalizeLoginId(raw) {
    var v = String(raw || '').trim();
    if (!v) return '';
    if (v.indexOf('@') >= 0) return v.toLowerCase();
    var domain = String(CFG.LOGIN_ID_DOMAIN || '').trim().replace(/^@+/, '');
    return domain ? (v.toLowerCase() + '@' + domain) : v;
  }

  function friendlyAuthError(err) {
    var msg = String((err && (err.message || err.error_description || err.msg)) || '');
    var code = String((err && err.code) || '');
    if (/invalid login credentials/i.test(msg) || code === 'invalid_credentials') {
      return '이메일 또는 비밀번호가 올바르지 않습니다. 다시 확인해 주세요.';
    }
    if (/email not confirmed/i.test(msg)) {
      return '이메일 확인이 아직 안 되었습니다. 사장님께 계정 확인을 요청하세요.';
    }
    if (/rate limit|too many/i.test(msg)) {
      return '로그인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.';
    }
    if (/failed to fetch|network|load failed|timeout|offline/i.test(msg)) {
      return '인터넷 연결을 확인해 주세요. 연결이 안 되면 잠시 후 다시 시도해 주세요.';
    }
    return msg || '로그인에 실패했습니다. 잠시 후 다시 시도해 주세요.';
  }

  function fetchMember(userId) {
    return client
      .from('crm_store_members')
      .select('store_id, display_name, role')
      .eq('user_id', userId)
      .maybeSingle()
      .then(function (res) {
        if (res.error) {
          var em = String(res.error.message || '');
          if (/does not exist|relation .*crm_store_members/i.test(em)) {
            throw new Error('공용 DB에 업체 회원 표가 아직 없습니다. supabase_schema.sql 을 먼저 실행해 주세요.');
          }
          if (/failed to fetch|network/i.test(em)) {
            throw new Error('인터넷 연결을 확인해 주세요.');
          }
          throw new Error('계정 정보를 확인하지 못했습니다: ' + em);
        }
        return res.data || null;
      });
  }

  function signIn(identifier, password) {
    if (!configured) {
      return Promise.reject(new Error('공용 DB가 아직 연결되지 않았습니다.'));
    }
    var email = normalizeLoginId(identifier);
    if (!email || email.indexOf('@') < 0) {
      return Promise.reject(new Error('이메일 주소를 입력해 주세요. (예: dugok1@naver.com)'));
    }
    if (!password) return Promise.reject(new Error('비밀번호를 입력해 주세요.'));

    return ensureClient()
      .then(function (c) {
        return c.auth.signInWithPassword({ email: email, password: password });
      })
      .then(function (res) {
        if (res.error) throw new Error(friendlyAuthError(res.error));
        session = res.data.session;
        return fetchMember(res.data.user.id);
      })
      .then(function (m) {
        if (!m) {
          // 업체에 등록되지 않은 계정 → 로그인 상태를 지우고 안내
          return client.auth.signOut().catch(function () {}).then(function () {
            session = null;
            throw new Error('이 계정은 아직 업체에 등록되지 않았습니다. 사장님께 계정 등록(업체 연결)을 요청하세요.');
          });
        }
        member = m;
        emit('auth', { session: session, member: member });
        return { session: session, member: member };
      });
  }

  function resumeSession() {
    if (!configured) return Promise.resolve(null);
    return ensureClient()
      .then(function (c) {
        return c.auth.getSession();
      })
      .then(function (res) {
        var s = res && res.data && res.data.session;
        if (!s || !s.user) return null;
        session = s;
        return fetchMember(s.user.id).then(function (m) {
          if (!m) { return client.auth.signOut().catch(function () {}).then(function () { session = null; return null; }); }
          member = m;
          return { session: session, member: member };
        });
      });
  }

  function stopRealtime() {
    if (channel && client) {
      try { client.removeChannel(channel); } catch (e) { /* ignore */ }
    }
    channel = null;
  }

  /**
   * 로그인한 계정의 비밀번호 바꾸기 (Supabase Auth updateUser)
   *   · 공용 DB가 연결되지 않았거나 로그인 전이면 안내 문구로 거절한다.
   *   · 성공하면 다음 로그인부터 새 비밀번호를 쓴다. (지금 로그인은 그대로 유지)
   */
  function changePassword(newPassword) {
    if (!configured) return Promise.reject(new Error('공용 DB 연결 후에 비밀번호 변경이 동작합니다.'));
    if (!member || !session) return Promise.reject(new Error('먼저 로그인해 주세요.'));
    var pw = String(newPassword || '');
    if (pw.length < 6) return Promise.reject(new Error('새 비밀번호는 6자리 이상으로 입력해 주세요.'));
    return ensureClient()
      .then(function (c) {
        return c.auth.updateUser({ password: pw });
      })
      .then(function (res) {
        if (res && res.error) {
          var msg = String(res.error.message || '');
          if (/at least 6|password should be/i.test(msg)) throw new Error('새 비밀번호는 6자리 이상으로 입력해 주세요.');
          if (/same as.*(old|previous)|should be different/i.test(msg)) throw new Error('지금 쓰는 비밀번호와 다른 새 비밀번호를 입력해 주세요.');
          if (/failed to fetch|network|timeout/i.test(msg)) throw new Error('인터넷 연결을 확인해 주세요.');
          throw new Error('비밀번호를 바꾸지 못했습니다: ' + msg);
        }
        if (res && res.data && res.data.user) {
          if (session) session.user = res.data.user;
        }
        return { ok: true };
      });
  }

  function signOut() {
    stopRealtime();
    clearTimeout(pushTimer); pushTimer = null;
    clearTimeout(retryTimer); retryTimer = null;
    var p = Promise.resolve();
    if (client) {
      p = client.auth.signOut().catch(function () {}).then(function () {});
    }
    return p.then(function () {
      session = null;
      member = null;
      activeStoreId = null;
      synced = false;
      pendingWhileUnsynced = false;
      pushing = false; pushAgain = false;
      shadow = { orders: new Map(), customers: new Map(), settings: '' };
      setStatus('local');
      emit('auth', null);
    });
  }

  // ───────────────────────── 데이터 주고받기 ─────────────────────────
  function attachStore(storeId, hooks) {
    activeStoreId = storeId;
    storeHooks = hooks || null;
  }

  function sortOrdersNewestFirst(list) {
    return (list || []).slice().sort(function (a, b) {
      var ka = ((a && a.date) || '') + ' ' + ((a && a.createdAt) || '');
      var kb = ((b && b.date) || '') + ' ' + ((b && b.createdAt) || '');
      if (ka !== kb) return kb.localeCompare(ka);
      return String((b && b.id) || '').localeCompare(String((a && a.id) || ''));
    });
  }

  function pullAll(storeId) {
    return Promise.all([
      client.from('crm_orders').select('id, data').eq('store_id', storeId),
      client.from('crm_customers').select('id, data').eq('store_id', storeId),
      client.from('crm_settings').select('data').eq('store_id', storeId).maybeSingle()
    ]).then(function (results) {
      var o = results[0], c = results[1], s = results[2];
      if (o.error) throw new Error('주문을 불러오지 못했습니다: ' + (o.error.message || '알 수 없는 오류'));
      if (c.error) throw new Error('고객을 불러오지 못했습니다: ' + (c.error.message || '알 수 없는 오류'));
      if (s.error) throw new Error('가게 설정을 불러오지 못했습니다: ' + (s.error.message || '알 수 없는 오류'));
      var orders = (o.data || []).map(function (r) { return r.data; }).filter(function (r) { return r && r.id; });
      var customers = (c.data || []).map(function (r) { return r.data; }).filter(function (r) { return r && r.id; });
      var settingsRow = s.data && s.data.data ? s.data.data : null;
      return { orders: sortOrdersNewestFirst(orders), customers: customers, settingsRow: settingsRow };
    });
  }

  // 객체 키 순서가 달라도 같은 내용이면 같은 문자열이 되도록 정렬해서 비교한다.
  // (수파베이스 jsonb 는 키 순서를 바꿔 저장하므로 일반 JSON.stringify 비교는 오탐이 난다)
  function canonicalJSON(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonicalJSON).join(',') + ']';
    return '{' + Object.keys(value).sort().map(function (k) {
      return JSON.stringify(k) + ':' + canonicalJSON(value[k]);
    }).join(',') + '}';
  }

  function dispatchRemote(change) {
    if (storeHooks && typeof storeHooks.applyRemote === 'function') {
      try { storeHooks.applyRemote(change); } catch (e) { /* ignore */ }
    }
    emit('remote', change);
  }

  function setShadowFromPull(pulled) {
    shadow = { orders: new Map(), customers: new Map(), settings: '' };
    (pulled.orders || []).forEach(function (o) { shadow.orders.set(o.id, canonicalJSON(o)); });
    (pulled.customers || []).forEach(function (c) { shadow.customers.set(c.id, canonicalJSON(c)); });
    if (pulled.settingsRow) {
      shadow.settings = canonicalJSON({
        settings: pulled.settingsRow.settings || {},
        products: pulled.settingsRow.products || []
      });
    }
  }

  function subscribeRealtime(storeId) {
    stopRealtime();
    channel = client.channel('crm-store-' + storeId + '-' + Date.now())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'crm_orders', filter: 'store_id=eq.' + storeId }, function (payload) {
        handleRealtime('crm_orders', payload);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'crm_customers', filter: 'store_id=eq.' + storeId }, function (payload) {
        handleRealtime('crm_customers', payload);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'crm_settings', filter: 'store_id=eq.' + storeId }, function (payload) {
        handleRealtime('crm_settings', payload);
      })
      .subscribe(function (st) {
        if (st === 'SUBSCRIBED') {
          if (status !== 'syncing') setStatus('online');
          else if (synced) setStatus('online');
        } else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT') {
          if (member && activeStoreId) setStatus('offline');
        }
      });
  }

  function handleRealtime(table, payload) {
    if (!payload || !activeStoreId) return;
    var type = payload.eventType; // INSERT | UPDATE | DELETE
    if (table === 'crm_orders' || table === 'crm_customers') {
      var map = table === 'crm_orders' ? shadow.orders : shadow.customers;
      if (type === 'DELETE') {
        var delId = (payload.old && payload.old.id) || (payload.new && payload.new.id);
        if (!delId) return;
        map.delete(delId);
        dispatchRemote({ table: table, type: 'DELETE', id: delId, row: null });
      } else {
        var row = payload.new && payload.new.data;
        if (!row || !row.id) return;
        var json = canonicalJSON(row);
        if (map.get(row.id) === json) return; // 내가 올린 변경이 그대로 돌아온 것 → 무시
        map.set(row.id, json);
        dispatchRemote({ table: table, type: type, id: row.id, row: row });
      }
      return;
    }
    if (table === 'crm_settings') {
      if (type === 'DELETE') {
        shadow.settings = '';
        return;
      }
      var rowData = payload.new && payload.new.data;
      if (!rowData) return;
      var sJson = canonicalJSON({ settings: rowData.settings || {}, products: rowData.products || [] });
      if (shadow.settings === sJson) return;
      shadow.settings = sJson;
      dispatchRemote({ table: 'crm_settings', type: type, id: 'settings', settingsRow: rowData });
    }
  }

  function scheduleRetry(delay) {
    if (retryTimer || !member || !activeStoreId) return;
    retryTimer = setTimeout(function () {
      retryTimer = null;
      if (!member || !activeStoreId) return;
      if (!synced) attemptInitialSync();
      else flushPush();
    }, typeof delay === 'number' ? delay : 6000);
  }

  function attemptInitialSync() {
    if (!member || !activeStoreId || !client) return Promise.resolve();
    setStatus('syncing');
    return pullAll(activeStoreId)
      .then(function (pulled) {
        setShadowFromPull(pulled);
        synced = true;
        var mergeLocal = pendingWhileUnsynced;
        pendingWhileUnsynced = false;
        if (storeHooks && typeof storeHooks.applyPulled === 'function') {
          storeHooks.applyPulled(pulled, { mergeLocal: mergeLocal });
        }
        subscribeRealtime(activeStoreId);
        setStatus('online');
        // 처음 연결이면 가게 설정·상품 기본값을 올려 두고, 밀린 로컬 변경이 있으면 함께 올린다.
        return flushPush();
      })
      .catch(function (err) {
        setStatus('offline');
        scheduleRetry(6000);
        throw err;
      });
  }

  /** 로그인 직후 동기화 시작: 공용 DB에서 현재 업체 데이터를 불러온 뒤 실시간 구독을 건다. */
  function startSync(storeId) {
    if (!configured) return Promise.resolve();
    if (storeId) activeStoreId = storeId;
    if (!member || !activeStoreId) return Promise.reject(new Error('로그인 정보가 없습니다.'));
    return ensureClient().then(function () {
      if (synced) { flushPush(); return; }
      return attemptInitialSync();
    });
  }

  // ───────────────────────── 바뀐 행만 올리기 ─────────────────────────
  function schedulePush() {
    if (!configured || !member || !activeStoreId) return;
    if (!synced) { pendingWhileUnsynced = true; return; }
    clearTimeout(pushTimer);
    pushTimer = setTimeout(function () {
      pushTimer = null;
      flushPush();
    }, 320);
  }

  function buildOps(storeId, snap) {
    var ops = [];
    var orders = (snap && Array.isArray(snap.orders)) ? snap.orders : [];
    var customers = (snap && Array.isArray(snap.customers)) ? snap.customers : [];
    var seenOrders = new Set();
    orders.forEach(function (o) {
      if (!o || !o.id) return;
      seenOrders.add(o.id);
      var j = canonicalJSON(o);
      if (shadow.orders.get(o.id) !== j) {
        ops.push({ table: 'crm_orders', kind: 'upsert', id: o.id, data: o, json: j });
      }
    });
    shadow.orders.forEach(function (_v, id) {
      if (!seenOrders.has(id)) ops.push({ table: 'crm_orders', kind: 'delete', id: id });
    });

    var seenCustomers = new Set();
    customers.forEach(function (c) {
      if (!c || !c.id) return;
      seenCustomers.add(c.id);
      var j = canonicalJSON(c);
      if (shadow.customers.get(c.id) !== j) {
        ops.push({ table: 'crm_customers', kind: 'upsert', id: c.id, data: c, json: j });
      }
    });
    shadow.customers.forEach(function (_v, id) {
      if (!seenCustomers.has(id)) ops.push({ table: 'crm_customers', kind: 'delete', id: id });
    });

    var settingsPayload = {
      settings: (snap && snap.settings) || {},
      products: (snap && Array.isArray(snap.products)) ? snap.products : []
    };
    var sJson = canonicalJSON(settingsPayload);
    if (shadow.settings !== sJson) {
      ops.push({ table: 'crm_settings', kind: 'upsert', id: 'settings', data: settingsPayload, json: sJson });
    }
    return ops;
  }

  function applyOp(storeId, op) {
    if (op.table === 'crm_settings') {
      return client.from('crm_settings').upsert({ store_id: storeId, data: op.data }, { onConflict: 'store_id' });
    }
    if (op.kind === 'delete') {
      return client.from(op.table).delete().eq('store_id', storeId).eq('id', op.id);
    }
    return client.from(op.table).upsert({ store_id: storeId, id: op.id, data: op.data }, { onConflict: 'store_id,id' });
  }

  function markOpDone(op) {
    if (op.table === 'crm_settings') {
      if (op.kind === 'delete') shadow.settings = '';
      else shadow.settings = op.json;
      return;
    }
    var map = op.table === 'crm_orders' ? shadow.orders : shadow.customers;
    if (op.kind === 'delete') map.delete(op.id);
    else map.set(op.id, op.json);
  }

  function flushPush() {
    if (!configured || !member || !activeStoreId || !client || !synced) return Promise.resolve();
    if (pushing) { pushAgain = true; return Promise.resolve(); }
    if (!storeHooks || typeof storeHooks.getLocal !== 'function') return Promise.resolve();
    var storeId = activeStoreId;
    var ops;
    try { ops = buildOps(storeId, storeHooks.getLocal()); } catch (e) { return Promise.resolve(); }
    if (!ops.length) {
      if (status === 'syncing') setStatus('online');
      return Promise.resolve();
    }
    pushing = true;
    setStatus('syncing');
    var chain = Promise.resolve();
    var failed = null;
    ops.forEach(function (op) {
      chain = chain.then(function () {
        if (failed) return;
        return Promise.resolve(applyOp(storeId, op)).then(function (res) {
          if (res && res.error) {
            failed = res.error;
            return;
          }
          markOpDone(op);
        });
      });
    });
    return chain
      .then(function () {
        pushing = false;
        if (failed) {
          setStatus('offline');
          scheduleRetry(6000);
          return;
        }
        if (pushAgain) {
          pushAgain = false;
          return flushPush();
        }
        // 올리는 도중에 또 바뀐 게 있으면 이어서
        var more = [];
        try { more = buildOps(storeId, storeHooks.getLocal()); } catch (e) { more = []; }
        if (more.length) return flushPush();
        setStatus('online');
      })
      .catch(function () {
        pushing = false;
        setStatus('offline');
        scheduleRetry(6000);
      });
  }

  // ───────────────────────── 인터넷 연결 변화 ─────────────────────────
  window.addEventListener('offline', function () {
    if (configured && member && activeStoreId) setStatus('offline');
  });
  window.addEventListener('online', function () {
    if (!configured || !member || !activeStoreId) return;
    if (!synced) { attemptInitialSync().catch(function () {}); }
    else flushPush();
  });

  window.SanCrmCloud = {
    isConfigured: function () { return configured; },
    on: on,
    getStatus: function () { return status; },
    statusText: statusText,
    normalizeLoginId: normalizeLoginId,
    signIn: signIn,
    signOut: signOut,
    resumeSession: resumeSession,
    changePassword: changePassword,
    attachStore: attachStore,
    startSync: startSync,
    schedulePush: schedulePush,
    flushPush: flushPush,
    canonicalJSON: canonicalJSON,
    getMember: function () { return member; },
    getSession: function () { return session; }
  };
})();
