// meetpoint 폰 단독 웹앱의 화면 쪽 본체.
//
// 역할 나누기
//   · 계산은 작업 스레드(worker.mjs) 안의 파이썬이 한다. 여기서는 쪽지를 주고받기만 한다.
//   · 여기서 직접 하는 일은 세 가지뿐이다.
//       ① 카카오 장소 검색 심부름  (카카오 스크립트는 화면 쪽에서만 돈다)
//       ② 결과 지도를 입력 화면 위에 겹쳐 띄우기
//       ③ 이 기기에만 두는 것 보관: ODsay 키, 이번 달 ODsay 호출 횟수
// 입력 화면(web_form.html 을 그대로 쓴다)이 "찾아줘" 하면
//   파이썬에게 "검색이 필요한 출발지가 있어?" (search_requests) → 있으면 카카오에 물어 옴 → 파이썬에게 계산 맡김 (find_app)
//   → 돌아온 결과 지도(HTML)를 띄운다.  검색 규칙·계산·ODsay 호출은 전부 노트북 버전과 같은 파이썬 코드다.
(() => {
  "use strict";
  const CFG = {"version": "ebef748f533e", "kakao": "abc8a726e6565421e53fc5afab62be3a"};   // 빌드할 때 들어온다: { version: 빌드 지문, kakao: 카카오 JavaScript 키("" 이면 검색 끔) }

  // ---------- 작업 스레드와 쪽지 주고받기 ----------
  let worker = null, nextId = 1;
  const waiting = new Map();            // 쪽지 번호 → 답을 기다리는 쪽 { resolve, reject }
  function startWorker() {
    worker = new Worker("worker.mjs", { type: "module" });
    worker.onmessage = e => {
      if (typeof e.data === "string") {                        // 파이썬이 보낸 진행 상황: '{"progress":[지금, 전체]}'
        try {
          const p = JSON.parse(e.data).progress;
          if (p && backend.onProgress) backend.onProgress(p[0], p[1]);
        } catch (err) { /* 모르는 글은 무시 */ }
        return;
      }
      const w = waiting.get(e.data.id);
      if (!w) return;
      waiting.delete(e.data.id);
      if (e.data.ok) w.resolve(e.data.result); else w.reject(new Error(e.data.error));
    };
    worker.onerror = () => {                                   // 작업 스레드 자체가 죽었다 → 기다리던 것을 모두 실패로 돌리고, 다음에 새로 켠다
      for (const w of waiting.values()) w.reject(new Error("worker"));
      waiting.clear(); worker = null; booted = null;
    };
  }
  function send(op, ...args) {
    if (!worker) startWorker();
    return new Promise((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      worker.postMessage({ id, op, args });
    });
  }
  // 작업 스레드에 보내는 첫 쪽지는 늘 "boot" 다: 이 기기에 보관해 둔 ODsay 결과 꾸러미를 같이 넘겨야 하기 때문이다.
  let booted = null;
  function boot() {
    if (!booted) {
      booted = send("boot", savedCache());
      booted.catch(() => { booted = null; });
    }
    return booted;
  }
  const ask = (op, ...args) => boot().then(() => send(op, ...args));

  // ---------- 이 기기에만 두는 것 ----------
  // ODsay 키: 돈이 나가는 키라서 공개 페이지에 넣지 않는다. 사용자가 이 기기에 한 번 넣으면 이 브라우저 저장소에만 둔다.
  // 호출 횟수: 이 기기에서 이번 달에 ODsay 를 몇 번 불렀는지(노트북에서 부른 것은 노트북 장부에 따로 있다).
  // ODsay 결과 꾸러미: 정밀 계산으로 받은 경로 결과. 받은 지 24시간 안에는 같은 검색을 다시 봐도 돈이 들지 않게 보관한다
  //   (노트북의 24시간 캐시 파일과 같은 정책. ODsay 약관 때문에 그보다 오래 두지 않는다). 카카오 검색 결과는 보관하지 않는다.
  const KEY_AT = "meetpoint.odsay.key.v1", USE_AT = "meetpoint.odsay.usage.v1", CACHE_AT = "meetpoint.odsay.cache.v1";
  const DAY_MS = 24 * 3600 * 1000;
  const store = {
    get(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } },
    set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} },
  };
  const thisMonth = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"); };
  const readUsage = () => { try { return JSON.parse(store.get(USE_AT) || "{}") || {}; } catch (e) { return {}; } };
  function savedCache() {
    try {
      const saved = JSON.parse(store.get(CACHE_AT) || "null");
      if (saved && typeof saved.text === "string" && Date.now() - saved.t < DAY_MS) return saved.text;
    } catch (e) { /* 깨진 값은 버린다 */ }
    store.del(CACHE_AT);                    // 없거나, 깨졌거나, 24시간이 지났다
    return "";
  }
  const key = {
    get: () => store.get(KEY_AT),
    set: v => store.set(KEY_AT, String(v).trim()),
    clear: () => store.del(KEY_AT),
  };
  const usage = {
    get: () => { const n = readUsage()[thisMonth()]; return Number.isInteger(n) && n > 0 ? n : 0; },
    add: n => { if (n > 0) store.set(USE_AT, JSON.stringify({ [thisMonth()]: usage.get() + n })); },   // 지난달 것은 버린다
  };

  // ---------- 카카오 장소 검색 (심부름) ----------
  // 여기 쓰는 키는 '브라우저용(JavaScript) 키'다. 공개 페이지에 들어가는 것을 전제로 만든 키이고,
  // 카카오 설정에 등록한 사이트 주소에서만 동작한다. (숨겨야 하는 카카오 REST 키는 이 앱에 들어 있지 않다.)
  const WAIT_MS = 8000;
  const timeout = (promise, why) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error(why)), WAIT_MS))]);
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const tag = document.createElement("script");
      tag.src = src; tag.onload = resolve; tag.onerror = () => reject(new Error("스크립트를 못 받음"));
      document.head.appendChild(tag);
    });
  }
  let kakaoLoading = null;
  function loadKakao() {
    if (kakaoLoading) return kakaoLoading;
    kakaoLoading = timeout((async () => {
      await loadScript("https://dapi.kakao.com/v2/maps/sdk.js?appkey=" + encodeURIComponent(CFG.kakao) + "&libraries=services&autoload=false");
      await new Promise(done => kakao.maps.load(done));
      return { places: new kakao.maps.services.Places(), geocoder: new kakao.maps.services.Geocoder(), status: kakao.maps.services.Status };
    })(), "카카오 응답 없음");
    kakaoLoading.catch(() => { kakaoLoading = null; });
    return kakaoLoading;
  }
  // 한 번의 검색. step = 파이썬이 정해 준 조건 { kind: "keyword"|"address", size, rect? }.  rect = "왼쪽 경도,아래 위도,오른쪽 경도,위 위도"
  function searchOnce(k, q, step) {
    return timeout(new Promise(resolve => {
      const back = (data, status) => resolve({ data: data || [], status });
      if (step.kind === "address") { k.geocoder.addressSearch(q, back, { size: step.size }); return; }
      const opts = { size: step.size };
      if (step.rect) {
        const [x1, y1, x2, y2] = step.rect.split(",").map(Number);
        opts.bounds = new kakao.maps.LatLngBounds(new kakao.maps.LatLng(y1, x1), new kakao.maps.LatLng(y2, x2));
      }
      k.places.keywordSearch(q, back, opts);
    }), "카카오 응답 없음");
  }
  // 돌려주는 값: [{ q, steps: [단계별 문서 목록, …] } | { q, error: "이유" }]  — 그대로 파이썬에 넘긴다.
  // 모든 단계를 다 물어 온다(한꺼번에 물으니 느려지지 않는다). 어느 단계의 결과를 쓸지는 파이썬이 정한다(kakao.choose).
  async function searchAll(queries) {
    if (!queries.length) return [];
    const fail = why => queries.map(x => ({ q: x.q, error: why }));
    if (!CFG.kakao) return fail("이 앱은 장소 이름 검색이 꺼져 있음");
    if (navigator.onLine === false) return fail("인터넷 연결 없음");
    let k;
    try { k = await loadKakao(); } catch (e) { return fail("카카오에 연결하지 못함"); }
    return Promise.all(queries.map(async ({ q, steps }) => {
      // 단계마다: 찾았으면 문서 목록, 결과가 없으면 빈 목록, 실패했으면 null
      const got = await Promise.all(steps.map(step => searchOnce(k, q, step).then(
        r => (r.status === k.status.OK || r.status === k.status.ZERO_RESULT) ? r.data : null, () => null)));
      if (got.every(docs => docs === null || docs.length === 0) && got.some(docs => docs === null)) {
        return { q, error: "카카오 응답 오류" };       // 건진 것이 하나도 없는데 실패한 단계가 있다 → '결과 없음'이 아니라 '실패'
      }
      return { q, steps: got.map(docs => docs || []) };
    }));
  }

  // ---------- 결과 지도: 입력 화면 위에 겹쳐 띄우는 틀 ----------
  // 다른 주소로 넘어가지 않는 이유: 넘어가면 켜 둔 파이썬이 사라져서, 돌아올 때마다 다시 켜야 한다.
  let frame = null;
  function showResult(html) {
    closeResult();
    frame = document.createElement("iframe");
    frame.setAttribute("title", "결과 지도");
    frame.setAttribute("allow", "web-share; clipboard-write");   // 결과 화면의 '공유' 버튼이 이 틀 안에서도 공유 창·복사를 쓸 수 있게
    frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0;background:#f5f5f7;z-index:10";
    frame.srcdoc = html;
    document.body.appendChild(frame);
    document.documentElement.style.overflow = "hidden";       // 뒤에 깔린 입력 화면이 같이 스크롤되지 않게
    history.pushState({ meetpointResult: true }, "");          // 폰의 '뒤로' 버튼이 앱을 닫지 않고 결과만 닫게
  }
  function closeResult() {
    if (!frame) return;
    frame.remove(); frame = null;
    document.documentElement.style.overflow = "";
  }
  window.addEventListener("popstate", closeResult);
  // 지도 안의 '다시 찾기' 버튼은 바깥(여기)으로 "meetpoint-back" 이라고 알려 온다 → '뒤로'를 한 번 누른 것과 같게 처리한다
  window.addEventListener("message", e => {
    if (frame && e.source === frame.contentWindow && e.data === "meetpoint-back") history.back();
  });

  // ---------- 입력 화면이 계산을 맡기는 창구 ----------
  const backend = window.MEETPOINT_BACKEND = {
    downMessage: "계산 프로그램을 불러오지 못했어요. 인터넷에 연결된 상태로 한 번 열면 그다음부터는 인터넷 없이도 돼요.",
    key, usage,                 // 입력 화면이 'ODsay 키 넣기' 칸과 이번 달 사용량을 보여주는 데 쓴다
    onProgress: null,           // 입력 화면이 넣어 두면 정밀 계산 중에 (지금, 전체) 로 불린다
    async find(payload) {
      const precise = payload.precise === true;
      const cachedOnly = precise && payload.cached_only === true;   // '최근 검색'에서 다시 볼 때: 받아 둔 결과만 쓰고 새로 부르지 않는다
      if (precise && !cachedOnly && !key.get()) return { ok: false, error: "정밀 계산을 하려면 ODsay 키를 먼저 넣고 저장해 주세요." };
      if (precise && !cachedOnly && navigator.onLine === false) return { ok: false, error: "정밀 계산은 인터넷이 필요해요. 연결하고 다시 하거나, 정밀 계산을 끄고 찾아 주세요." };
      // fair = 순위 기준, hubs = 번화가만 보기, shared = 공유 링크로 들어온 검색인가 (해석은 파이썬 webcore.parse_options 가 한다)
      const text = JSON.stringify({ people: payload.people, mode: payload.mode, fair: payload.fair, hubs: payload.hubs, shared: payload.shared });
      let out;
      try {
        const plan = JSON.parse(await ask("requests", text));
        const searched = plan.ok ? await searchAll(plan.queries) : [];   // 입력이 이상하면 검색하지 않는다(오류 문장은 아래 계산이 돌려준다)
        const options = precise ? { precise: true, cached_only: cachedOnly, odsay_key: key.get(), month_calls: usage.get() } : {};
        options.share_base = location.origin + location.pathname;      // 공유 링크의 앞부분 = 지금 이 앱이 열려 있는 주소
        out = JSON.parse(await ask("find", text, JSON.stringify(searched), JSON.stringify(options)));
      } catch (e) {
        if (e.message === "boot") throw e;                            // 계산 프로그램을 못 켰다 → 입력 화면이 downMessage 를 보여준다
        return { ok: false, error: "계산하다가 문제가 생겼어요. 앱을 닫았다가 다시 열어서 해 주세요." };
      }
      usage.add(out.called || 0);                                     // 실패했더라도 실제로 부른 만큼은 적는다
      if (out.cache) store.set(CACHE_AT, JSON.stringify({ t: Date.now(), text: out.cache }));   // 새로 받은 결과를 24시간 보관
      if (out.ok) { showResult(out.html); return { ok: true }; }
      return { ok: false, error: out.error };
    },
  };
  window.MEETPOINT_APP = { boot, ask, searchAll, version: CFG.version, installState: () => installState() };   // 확인·디버깅용

  // ---------- '앱으로 설치' 안내 ----------
  // 브라우저가 "이 페이지는 앱으로 설치할 수 있어"라고 알려 오면(beforeinstallprompt) 그 신호를 잡아 두었다가,
  // 사용자가 버튼을 누를 때 설치 창을 띄운다. 이 신호는 안드로이드·PC 의 크롬 계열만 준다.
  // 신호가 없는 곳(아이폰 등)에서는 직접 하는 방법을 글로 알려 준다. 이미 설치해서 앱으로 연 경우에는 아무것도 보여주지 않는다.
  const INSTALL_TEXT = {
    ready: "홈 화면에 아이콘이 생기고, 인터넷이 없어도 열려요.",
    inapp: "메신저 안의 브라우저에서는 설치할 수 없어요. 메뉴에서 ‘다른 브라우저로 열기’를 눌러 크롬이나 사파리로 열어 주세요.",
    ios: "앱처럼 쓰려면 사파리의 공유 버튼을 누른 뒤 ‘홈 화면에 추가’를 눌러 주세요.",
    other: "앱처럼 쓰려면 브라우저 메뉴에서 ‘홈 화면에 추가’(또는 ‘앱 설치’)를 눌러 주세요.",
  };
  let installEvent = null;
  function installState() {
    const ua = navigator.userAgent || "";
    if (window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true) return "installed";
    if (/KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|Line\//i.test(ua)) return "inapp";
    if (installEvent) return "ready";
    return /iPhone|iPad|iPod/.test(ua) ? "ios" : "other";
  }
  function renderInstall() {
    const box = document.getElementById("install");
    if (!box) return;
    const state = installState();
    box.hidden = state === "installed";
    if (box.hidden) return;
    document.getElementById("installBtn").hidden = state !== "ready";
    document.getElementById("installText").textContent = INSTALL_TEXT[state];
  }
  window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvent = e; renderInstall(); });
  window.addEventListener("appinstalled", () => { installEvent = null; const box = document.getElementById("install"); if (box) box.hidden = true; });
  document.addEventListener("DOMContentLoaded", () => {
    renderInstall();
    document.getElementById("installBtn").addEventListener("click", async () => {
      if (!installEvent) return;
      const asked = installEvent;
      installEvent = null;                    // 설치 창은 신호 하나로 한 번만 띄울 수 있다
      asked.prompt();
      try { await asked.userChoice; } catch (e) { /* 창을 그냥 닫은 경우 */ }
      renderInstall();
    });
  });

  // 화면이 뜨자마자 미리 켜 둔다(사용자가 입력하는 동안 준비가 끝난다)
  window.addEventListener("load", () => { boot().catch(() => {}); });

  // ---------- 오프라인 저장(서비스 워커) ----------
  // https 나 localhost 에서만 등록된다(브라우저 규칙). 같은 와이파이의 http 주소로 열면 이 부분만 건너뛰고 나머지는 동작한다.
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    // 새 버전이 설치되면 화면을 한 번 새로 연다(안 그러면 다음에 열 때까지 옛 화면이 보인다).
    // 처음 설치할 때는 새로 열 필요가 없다 → '이미 서비스 워커가 맡고 있던 화면'일 때만 한다.
    // 입력하던 내용은 글자를 칠 때마다 저장되므로 새로 열려도 그대로 남는다. 결과 지도를 보는 중이거나 계산 중이면 방해하지 않는다.
    const hadWorker = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadWorker || reloaded || frame || waiting.size) return;
      reloaded = true; location.reload();
    });
    window.addEventListener("load", () => { navigator.serviceWorker.register("sw.js").catch(() => {}); });
  }
})();
