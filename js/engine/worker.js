// 影像引擎的背景執行緒：主畫面不會因為影像處理而卡住。
// 收到 { id, type, payload }，執行 tasks.js 裡同名的工作，回傳 { id, result } 或 { id, error }。
// OpenCV 只有傳統格式，所以這裡不是 module worker，其他模組用 import() 載入
importScripts('../../vendor/opencv-4.8.0.js');

const ready = Promise.all([
    import('./tasks.js'),
    new Promise((resolve) => {
        if (cv.Mat) resolve();
        else cv.onRuntimeInitialized = () => resolve();
    })
]).then(([{ createTasks }]) => {
    self.postMessage({ type: 'ready' });
    return createTasks(cv);
});
ready.catch(error => self.postMessage({ type: 'failed', error: String(error) }));

self.onmessage = async ({ data: { id, type, payload } }) => {
    try {
        self.postMessage({ id, result: await (await ready)[type](payload) });
    } catch (err) {
        console.error('[影像引擎]', err);
        self.postMessage({ id, error: String(err?.message || err) });
    }
};
