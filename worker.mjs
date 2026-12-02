// meetpoint 폰 단독 웹앱의 '작업 스레드'(Web Worker). 파이썬(Pyodide)은 여기서 돈다.
//
// 왜 화면과 따로 돌리나
//   · 정밀 계산은 ODsay 를 수십 번 부르느라 30초쯤 걸린다. 화면과 같은 곳에서 돌리면 그동안 화면이 얼어붙는다.
//   · 우리 파이썬 코드는 "부르고 → 답을 기다리고 → 다음 줄" 식이다. 브라우저는 화면 쪽에서 그렇게 '기다리는' 요청을
//     쓰지 못하게 하지만, 작업 스레드 안에서는 된다. 그래서 파이썬이 여기서는 인터넷(ODsay)을 직접 부를 수 있다
//     (meetpoint/browser.py 가 그 연결을 맡는다).
//
// 화면(app.js)과는 쪽지(postMessage)로만 이야기한다.
//   화면 → 여기:  { id, op: "boot" | "requests" | "find", args: [글, …] }
//                 boot 의 args[0] = 화면이 이 기기에 보관해 둔 ODsay 결과 꾸러미(없으면 빈 글). 파이썬의 캐시 파일 자리에 써 준다.
//   여기 → 화면:  { id, ok: true, result: 글 }  |  { id, ok: false, error: 글 }
//                 '{"progress":[지금, 전체]}' (글 한 줄)  ← 정밀 계산 중에 파이썬이 직접 보낸다
// 모듈 방식(.mjs)인 이유: 이 버전의 Pyodide 는 모듈 방식 작업 스레드만 지원한다.
const CFG = {"pyodide": "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/"};   // 빌드할 때 들어온다: { pyodide: 실행기 주소 }

let booting = null;
function boot(savedCache) {
  if (booting) return booting;
  booting = (async () => {
    // cache: "no-cache" = 브라우저가 따로 기억해 둔 사본을 쓰기 전에 서버에 "바뀌었어?" 하고 물어본다.
    // 서비스 워커가 맡고 있을 때는 어차피 저장해 둔 묶음을 받는다(오프라인에서도 된다). 이 옵션은 서비스 워커를 건너뛰는
    // 경우(강력 새로고침, 첫 방문)에 새 화면 + 옛 계산 묶음이 섞이는 것을 막는다(2026-12-02 실제로 겪음).
    const bundle = fetch("bundle.json", { cache: "no-cache" }).then(r => { if (!r.ok) throw new Error("bundle.json " + r.status); return r.json(); });
    const { loadPyodide } = await import(CFG.pyodide + "pyodide.mjs");
    const py = await loadPyodide({ indexURL: CFG.pyodide });
    for (const [path, text] of Object.entries(await bundle)) {
      const full = "/app/" + path;
      py.FS.mkdirTree(full.slice(0, full.lastIndexOf("/")));
      py.FS.writeFile(full, text);
    }
    // 이 가상 폴더는 앱을 닫으면 사라진다. 그래서 24시간짜리 ODsay 결과(캐시 파일)는 화면 쪽이 보관했다가 여기로 되돌려 준다.
    // 24시간이 지난 항목은 파이썬의 Cache 가 읽을 때 스스로 버린다.
    if (savedCache) py.FS.writeFile("/app/.meetpoint_cache.json", savedCache);
    py.runPython([
      "import sys",
      'sys.path.insert(0, "/app")',
      "from meetpoint import browser",
      "browser.install()",                                  // 인터넷으로 나가는 길을 브라우저 것으로 바꿔 끼운다
      "from meetpoint.webcore import search_requests, find_app",
    ].join("\n"));
    return { requests: py.globals.get("search_requests"), find: py.globals.get("find_app") };
  })();
  booting.catch(() => { booting = null; });                 // 실패하면 다음 요청 때 다시 시도할 수 있게 비운다
  return booting;
}

self.onmessage = async event => {
  const { id, op, args } = event.data;
  try {
    const py = await boot(op === "boot" ? args[0] : "");
    let result = "";
    if (op === "requests") result = py.requests(args[0]);
    else if (op === "find") result = py.find(args[0], args[1], args[2]);
    else if (op !== "boot") throw new Error("모르는 요청");
    self.postMessage({ id, ok: true, result });
  } catch (e) {
    console.error("[meetpoint worker]", op, e);              // 자세한 내용은 개발자 도구에만 남긴다
    self.postMessage({ id, ok: false, error: op === "boot" ? "boot" : "run" });
  }
};
