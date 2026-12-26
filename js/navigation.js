// 讓手機的返回鍵 / 返回手勢退回上一個畫面，而不是直接離開 App。
//
// 做法：瀏覽紀錄的層數永遠跟畫面的層數一致（首頁 0、編輯 1、結果 2，再加上打開的面板）。
// - getDepth()：目前畫面的層數
// - goBack()：退回一層；不能退（例如要先問使用者）時回傳 false。
//   使用者之後同意離開，畫面改變時再呼叫 sync()
// 畫面改變後呼叫回傳的 sync()。
export function createBackNavigation({ getDepth, goBack }) {
    const historyDepth = () => window.history.state?.scannerDepth || 0;
    let traversing = false; // 由程式觸發的前進 / 後退，不是使用者按的
    let syncQueued = false;
    let traverseTimer = null;

    function traverse(delta) {
        traversing = true;
        clearTimeout(traverseTimer);
        traverseTimer = setTimeout(() => { traversing = false; }, 1000); // 沒收到 popstate 時不要卡住
        window.history.go(delta);
    }

    // 切換畫面時會連續改好幾個狀態，等全部改完再同步一次
    function sync() {
        if (syncQueued) return;
        syncQueued = true;
        queueMicrotask(() => {
            syncQueued = false;
            syncNow();
        });
    }

    function syncNow() {
        if (traversing) return;
        const target = getDepth();
        const current = historyDepth();
        if (target < current) traverse(target - current);
        for (let depth = current + 1; depth <= target; depth++) {
            window.history.pushState({ scannerDepth: depth }, '');
        }
    }

    window.addEventListener('popstate', () => {
        if (traversing) {
            traversing = false;
            clearTimeout(traverseTimer);
            syncNow(); // 等待期間畫面可能又變了
            return;
        }
        const current = historyDepth();
        while (getDepth() > current && goBack()) { /* 一層一層退 */ }
        // 還留在原本的畫面：回到剛才那一筆紀錄。不能重新 pushState，
        // 否則瀏覽器會因為沒有使用者操作而在下次返回時略過它
        if (getDepth() > current) traverse(getDepth() - current);
        else syncNow();
    });

    // 重新整理後畫面回到首頁，但瀏覽紀錄還停在原本的層數
    if (historyDepth() > 0) traverse(-historyDepth());

    return sync;
}
