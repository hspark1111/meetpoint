// 서비스 워커: 앱 파일을 폰에 저장해 두고, 다음부터는 저장해 둔 것으로 연다(인터넷이 없어도 열린다).
//
// 서비스 워커란: 브라우저가 페이지와 따로 돌려 주는 작은 스크립트. 페이지가 파일을 요청할 때마다 중간에서 가로채
//               "인터넷에서 받을까, 저장해 둔 걸 줄까"를 정할 수 있다.
// 여기서 쓰는 규칙: 저장해 둔 것이 있으면 그것을 준다. 없으면 인터넷에서 받고, 받은 것을 저장한다.
//
// 저장소를 둘로 나눈 이유
//   · 앱 저장소(작다, 약 0.35 MB): 우리 파일. 빌드할 때마다 VERSION 이 바뀌어 새로 받는다.
//   · 실행기 저장소(크다, 약 6 MB): 파이썬 실행기. 실행기 버전이 그대로면 다시 받지 않는다.
//   하나로 합쳐 두면 글자 하나만 고쳐도 6 MB 를 다시 받아야 해서, 새 버전이 폰에 반영되는 데 한참 걸렸다.
// 새 버전이 반영되는 순서: 브라우저가 이 파일이 달라진 걸 알아챔 → 새 앱 저장소에 새 파일을 받음 → 옛 앱 저장소를 지움
//                        → 열려 있던 화면에 "바뀌었다"고 알림(app.js 가 화면을 한 번 새로 연다).
const VERSION = "9c8818cadb51";
const RUNTIME_ID = "v314.0.8";
const APP_CACHE = "meetpoint-app-" + VERSION;
const RUNTIME_CACHE = "meetpoint-runtime-" + RUNTIME_ID;
const SHELL = ["index.html", "app.js", "worker.mjs", "bundle.json", "manifest.webmanifest", "icon-192.png", "icon-512.png", "icon-maskable-512.png"];        // 우리 앱 파일 (빌드할 때 채워진다)
const RUNTIME = ["https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs", "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.asm.mjs", "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.asm.wasm", "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/python_stdlib.zip", "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide-lock.json"];    // 파이썬 실행기 파일 (다른 서버에 있다)

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const app = await caches.open(APP_CACHE);
    // cache: "reload" = 브라우저가 따로 기억해 둔 옛 사본을 쓰지 말고 서버에서 새로 받아라. 우리 파일은 전부 받아야 설치 성공.
    await app.addAll(SHELL.map(url => new Request(url, { cache: "reload" })));
    // 실행기는 없는 것만, 받을 수 있는 만큼만 미리 받는다. 여기서 못 받은 것은 처음 쓸 때 받아서 저장한다.
    const runtime = await caches.open(RUNTIME_CACHE);
    await Promise.all(RUNTIME.map(async url => { if (!(await runtime.match(url))) await runtime.add(url).catch(() => {}); }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith("meetpoint-") && name !== APP_CACHE && name !== RUNTIME_CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const ours = new URL(req.url).origin === self.location.origin;
  if (!ours && !RUNTIME.includes(req.url)) return;   // 우리 파일과 실행기 파일만 다룬다
  event.respondWith((async () => {
    const cache = await caches.open(ours ? APP_CACHE : RUNTIME_CACHE);
    // 화면 자체를 여는 요청은 주소 뒤에 무엇이 붙어 있든 index.html 을 준다
    const hit = await cache.match(req.mode === "navigate" ? "index.html" : req, { ignoreSearch: ours });
    if (hit) return hit;
    const res = await fetch(req);
    // 받아서 저장해 두는 것은 실행기 파일뿐이다(설치 때 못 받은 것을 처음 쓸 때 채운다).
    // 우리 파일은 설치 때 전부 저장되므로, 여기까지 온 우리 쪽 요청은 '앱이 쓰지 않는 파일'이다 → 저장하지 않는다.
    // (저장해 두면 다음부터 그 옛 사본만 돌려주게 된다. 실제로 sw.js 를 직접 받아 보다가 옛 사본이 박힌 적이 있다.)
    if (res.ok && !ours) cache.put(req, res.clone()).catch(() => {});
    return res;
  })());
});
