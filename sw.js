const CACHE_PREFIX = 'id-scanner-';
const CACHE_NAME = `${CACHE_PREFIX}v2.31.0`; // 更新版本號以觸發 PWA 強制更新

// App 自己的檔案：檔名不變、內容會變，安裝時必須略過 HTTP 快取，否則新版快取可能裝進舊檔
const appFiles = [
    './',
    './index.html',
    './css/styles.css',
    './js/app.js',
    './js/state.js',
    './js/ui.js',
    './js/image-loader.js',
    './js/aspect-ratio.js',
    './js/canvas-editor.js',
    './js/card-mode.js',
    './js/navigation.js',
    './js/shortcuts.js',
    './js/file-name.js',
    './js/markup.js',
    './js/markup-editor.js',
    './js/pdf-export.js',
    './js/text-finder.js',
    './js/filter-controls.js',
    './js/draft-store.js',
    './js/export-quality.js',
    './js/sharpness.js',
    './js/detection/opencv.js',
    './js/detection/document-detector.js',
    './js/engine/index.js',
    './js/engine/worker.js',
    './js/engine/tasks.js',
    './js/engine/cropper.js',
    './js/engine/image-filters.js',
    './js/engine/pixels.js',
    './manifest.json',
    './icon.svg',
    './icon-192.png',
    './icon-512.png',
    './shortcut-scan.png',
    './shortcut-card.png'
];

// 第三方套件：檔名含版本號、內容不變，可以沿用 HTTP 快取，避免重抓 10MB。
// 一律由本站提供；跨網域且沒有 CORS 標頭的檔案會讓整個 Service Worker 安裝失敗。
const vendorFiles = [
    './vendor/opencv-4.8.0.js',
    './vendor/jspdf-2.5.1.umd.min.js',
    './vendor/outfit-digits-600.woff2'
];

self.addEventListener('install', event => {
    event.waitUntil(
        caches.open(CACHE_NAME).then(cache => cache.addAll([
            ...appFiles.map(url => new Request(url, { cache: 'reload' })),
            ...vendorFiles
        ]))
    );
});

// 使用者在頁面上按「更新」時，讓等待中的新版立即啟用
self.addEventListener('message', event => {
    if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys().then(keys => Promise.all(
            keys
                // 同一個 github.io 網域下的其他專案共用 CacheStorage，只清自己的舊版本
                .filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
                .map(key => caches.delete(key))
        ))
    );
});

self.addEventListener('fetch', event => {
    // 只處理本站的 GET 請求，其他一律交給瀏覽器
    if (event.request.method !== 'GET') return;
    if (new URL(event.request.url).origin !== self.location.origin) return;

    event.respondWith((async () => {
        const cache = await caches.open(CACHE_NAME);
        // 忽略網址參數：從 LINE、Facebook 點進來會多出 ?fbclid=… 之類的字串，內容還是同一頁
        const cachedResponse = await cache.match(event.request, { ignoreSearch: true });
        if (cachedResponse) return cachedResponse;

        const networkResponse = await fetch(event.request);
        // 只快取成功的回應，避免把 404 / 503 永久存起來
        if (networkResponse.status === 200) {
            event.waitUntil(cache.put(event.request, networkResponse.clone()));
        }
        return networkResponse;
    })());
});
