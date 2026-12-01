// meetpoint 폰 단독 웹앱의 본체.
//
// 하는 일
//   1) 브라우저 안에서 도는 파이썬 실행기(Pyodide)를 켠다.
//   2) 우리 파이썬 코드와 지하철 데이터(bundle.json)를 그 안에 싣는다.
//   3) 입력 화면(web_form.html 을 그대로 쓴다)이 "찾아줘" 하면
//        ① 파이썬에게 "검색이 필요한 출발지가 있어?" 하고 묻고 (webcore.search_requests)
//        ② 있으면 카카오에 물어 오고 (파이썬은 브라우저 안에서 인터넷을 직접 못 부른다 → 이 심부름만 여기서 한다)
//        ③ 파이썬에게 계산을 맡긴 뒤 (webcore.find_app), 돌아온 결과 지도(HTML)를 입력 화면 위에 겹쳐 띄운다.
// 계산과 검색 규칙(서울 먼저 등)은 노트북 버전과 같은 파이썬 코드에 있다. 여기에는 없다.
(() => {
  "use strict";
  const CFG = {"pyodide": "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/", "version": "10dc11f24bca", "kakao": "abc8a726e6565421e53fc5afab62be3a"};   // 빌드할 때 들어온다: { pyodide: 실행기 주소, version: 빌드 지문, kakao: 카카오 JavaScript 키("" 이면 검색 끔) }

  // ---------- 파이썬 켜기 (한 번만. 실패하면 다음에 다시 시도할 수 있게 비운다) ----------
  let booting = null;
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const tag = document.createElement("script");
      tag.src = src; tag.onload = resolve; tag.onerror = () => reject(new Error("스크립트를 못 받음"));
      document.head.appendChild(tag);
    });
  }
  function boot() {
    if (booting) return booting;
    booting = (async () => {
      const bundle = fetch("bundle.json").then(r => { if (!r.ok) throw new Error("bundle.json " + r.status); return r.json(); });
      await loadScript(CFG.pyodide + "pyodide.js");
      const py = await loadPyodide({ indexURL: CFG.pyodide });
      for (const [path, text] of Object.entries(await bundle)) {
        const full = "/app/" + path;
        py.FS.mkdirTree(full.slice(0, full.lastIndexOf("/")));
        py.FS.writeFile(full, text);
      }
      py.runPython('import sys\nsys.path.insert(0, "/app")\nfrom meetpoint.webcore import search_requests, find_app');
      return { requests: py.globals.get("search_requests"), find: py.globals.get("find_app") };
    })();
    booting.catch(() => { booting = null; });
    return booting;
  }

  // ---------- 카카오 장소 검색 (심부름) ----------
  // 여기 쓰는 키는 '브라우저용(JavaScript) 키'다. 공개 페이지에 들어가는 것을 전제로 만든 키이고,
  // 카카오 설정에 등록한 사이트 주소에서만 동작한다. (숨겨야 하는 REST 키·ODsay 키는 이 앱에 들어 있지 않다.)
  const WAIT_MS = 8000;
  const timeout = (promise, why) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error(why)), WAIT_MS))]);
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
  window.MEETPOINT_BACKEND = {
    downMessage: "계산 프로그램을 불러오지 못했어. 인터넷에 연결된 상태로 한 번 열어 주면 그다음부터는 인터넷 없이도 돼.",
    async find(payload) {
      const py = await boot();
      const text = JSON.stringify(payload);
      const plan = JSON.parse(py.requests(text));
      const searched = plan.ok ? await searchAll(plan.queries) : [];   // 입력이 이상하면 검색하지 않는다(오류 문장은 아래 계산이 돌려준다)
      const out = JSON.parse(py.find(text, JSON.stringify(searched)));
      if (out.ok) { showResult(out.html); return { ok: true }; }
      return out;
    },
  };
  window.MEETPOINT_APP = { boot, searchAll, version: CFG.version };   // 확인·디버깅용

  // 화면이 뜨자마자 미리 켜 둔다(사용자가 입력하는 동안 준비가 끝난다)
  window.addEventListener("load", () => { boot().catch(() => {}); });

  // ---------- 오프라인 저장(서비스 워커) ----------
  // https 나 localhost 에서만 등록된다(브라우저 규칙). 같은 와이파이의 http 주소로 열면 이 부분만 건너뛰고 나머지는 동작한다.
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    // 새 버전이 설치되면 화면을 한 번 새로 연다(안 그러면 다음에 열 때까지 옛 화면이 보인다).
    // 처음 설치할 때는 새로 열 필요가 없다 → '이미 서비스 워커가 맡고 있던 화면'일 때만 한다.
    // 입력하던 내용은 글자를 칠 때마다 저장되므로 새로 열려도 그대로 남는다. 결과 지도를 보는 중이면 방해하지 않는다.
    const hadWorker = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadWorker || reloaded || frame) return;
      reloaded = true; location.reload();
    });
    window.addEventListener("load", () => { navigator.serviceWorker.register("sw.js").catch(() => {}); });
  }
})();
