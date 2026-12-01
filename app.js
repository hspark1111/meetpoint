// meetpoint 폰 단독 웹앱의 본체.
//
// 하는 일
//   1) 브라우저 안에서 도는 파이썬 실행기(Pyodide)를 켠다.
//   2) 우리 파이썬 코드와 지하철 데이터(bundle.json)를 그 안에 싣는다.
//   3) 입력 화면(web_form.html 을 그대로 쓴다)이 "찾아줘" 하면 파이썬의 webcore.find_offline 을 부르고,
//      돌아온 결과 지도(HTML)를 입력 화면 위에 겹쳐 띄운다.
// 계산은 노트북 버전과 같은 파이썬 코드가 한다. 여기에는 계산이 없다.
(() => {
  "use strict";
  const CFG = {"pyodide": "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/", "version": "26cd7a2e1d3c"};   // 빌드할 때 들어온다: { pyodide: 실행기 주소, version: 이 빌드의 지문 }

  // ---------- 파이썬 켜기 (한 번만. 실패하면 다음에 다시 시도할 수 있게 비운다) ----------
  let booting = null;
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const tag = document.createElement("script");
      tag.src = src; tag.onload = resolve; tag.onerror = () => reject(new Error("스크립트를 못 받음: " + src));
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
      py.runPython('import sys\nsys.path.insert(0, "/app")\nfrom meetpoint.webcore import find_offline');
      return py.globals.get("find_offline");
    })();
    booting.catch(() => { booting = null; });
    return booting;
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
      const findOffline = await boot();
      const out = JSON.parse(findOffline(JSON.stringify(payload)));
      if (out.ok) { showResult(out.html); return { ok: true }; }
      return out;
    },
  };
  window.MEETPOINT_APP = { boot, version: CFG.version };       // 확인·디버깅용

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
