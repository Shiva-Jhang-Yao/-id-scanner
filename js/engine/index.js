// 影像引擎（OpenCV）的入口。
// 平常在背景執行，主畫面不會卡住；瀏覽器不支援或背景執行失敗時，才改在主緒執行。
// 兩種情況用同一份程式（tasks.js），而且同時只有一份引擎，才不會多佔一倍的記憶體。

const OPENCV_URL = new URL('../../vendor/opencv-4.8.0.js', import.meta.url).href;
const SLOW_MS = 30_000;

function supportsWorker() {
    return typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap === 'function';
}

// 兩種執行方式都提供 { run(type, payload, transfer), getImage(source), dispose() }
function startWorker() {
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL('./worker.js', import.meta.url));
        const waiting = new Map();
        let nextId = 0;
        const fail = (message) => {
            worker.terminate();
            reject(new Error(message));
            waiting.forEach(request => request.reject(new Error(message)));
            waiting.clear();
        };
        const backend = {
            run: (type, payload, transfer = []) => new Promise((resolve, reject) => {
                const id = ++nextId;
                waiting.set(id, { resolve, reject });
                worker.postMessage({ id, type, payload }, transfer);
            }),
            // 要傳給背景的圖片；傳過去之後這裡就不再佔記憶體
            getImage: source => createImageBitmap(source),
            dispose: () => fail('影像引擎重新啟動')
        };
        worker.onmessage = ({ data }) => {
            if (data.type === 'ready') return resolve(backend);
            if (data.type === 'failed') return fail(data.error);
            const request = waiting.get(data.id);
            waiting.delete(data.id);
            if ('error' in data) request?.reject(new Error(data.error));
            else request?.resolve(data.result);
        };
        // 例如 opencv.js 下載失敗：不會再有回覆，等待中的工作都要結束
        worker.onerror = event => fail(event.message || '背景執行失敗');
    });
}

async function startOnMainThread() {
    if (!window.cv?.Mat) {
        await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.async = true;
            script.src = OPENCV_URL;
            script.onload = () => {
                if (window.cv.Mat) resolve();
                else window.cv.onRuntimeInitialized = () => resolve();
            };
            script.onerror = () => reject(new Error(`載入失敗：${OPENCV_URL}`));
            document.head.appendChild(script);
        });
    }
    const { createTasks } = await import('./tasks.js');
    const tasks = createTasks(window.cv);
    return { run: async (type, payload) => tasks[type](payload), getImage: async source => source, dispose() {} };
}

// 網路慢只會呼叫 onSlow、不會放棄；真的載入失敗才呼叫 onError
export function createEngine({ onReady, onSlow, onError }) {
    let isReady = false;
    let failures = 0;
    let avoidOriginal = false;
    let photo = null;           // 目前的照片（canvas）
    let backend = null;         // 啟動中或執行中的引擎（Promise）
    let photoSent = null;       // 照片已經交給哪一個引擎：{ backend, photo, done }

    async function start() {
        if (failures < 2 && supportsWorker()) {
            try {
                return await startWorker();
            } catch (err) {
                console.warn('無法在背景執行影像引擎，改在主緒執行', err);
                failures = 2;
            }
        }
        return startOnMainThread();
    }

    const slowTimer = setTimeout(onSlow, SLOW_MS);
    backend = start();
    backend.then(() => { isReady = true; onReady(); }, (err) => { console.error('影像引擎載入失敗', err); onError(); })
        .finally(() => clearTimeout(slowTimer));

    async function sendPhoto(current) {
        if (photoSent?.backend !== current || photoSent.photo !== photo) {
            const send = async image => current.run('setPhoto', { image }, image instanceof HTMLCanvasElement ? [] : [image]);
            photoSent = { backend: current, photo, done: current.getImage(photo.canvas).then(send) };
        }
        await photoSent.done;
    }

    // 執行失敗（例如記憶體不足）時重新啟動引擎再試一次；連背景都不行才換成主緒
    async function run(perform) {
        for (let isRetry = false; ; isRetry = true) {
            const starting = backend, current = await starting;
            try {
                return await perform(current, isRetry);
            } catch (err) {
                if (backend !== starting) continue; // 其他工作已經重新啟動了
                if (++failures > 2) throw err;
                console.warn('影像引擎執行失敗，重新啟動', err);
                backend = start();
                current.dispose();
            }
        }
    }
    const runOnPhoto = (type, getPayload) => run(async (current, isRetry) => {
        await sendPhoto(current);
        return current.run(type, getPayload(isRetry));
    });

    return {
        get isReady() { return isReady; },
        // 換了照片或旋轉後呼叫；真的用到時才交給引擎
        setPhoto(canvas) { photo = { canvas }; },
        detect: options => runOnPhoto('detect', () => options),
        snap: options => runOnPhoto('snap', () => options),
        // 失敗過就不再讀原始照片，可能是記憶體不夠
        crop: params => runOnPhoto('crop', (isRetry) => {
            if (isRetry) avoidOriginal = true;
            return avoidOriginal ? { ...params, original: null } : params;
        }),
        findText: image => run(async (current) => {
            const copy = await current.getImage(image);
            return current.run('findText', { image: copy }, copy === image ? [] : [copy]);
        })
    };
}
