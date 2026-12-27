// 還沒匯出的掃描結果暫存在這支手機（IndexedDB）：開相機時記憶體不足，手機可能會把網頁關掉重開，掃好的才不會消失。
// 只存掃描好的圖片和濾鏡等設定，不存檔名；匯出或清空後立刻刪除，超過 24 小時的在下次開啟時刪除

const STORE = 'draft';
const META = 'meta'; // { savedAt, order: [圖片的 key], details }
const LOCK_WAIT_MS = 3000;
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export const isExpired = (savedAt, now = Date.now()) => !(savedAt <= now && now - savedAt < MAX_AGE_MS);

// 同時開兩個分頁時只有第一個使用暫存，才不會互相蓋掉。關掉分頁時瀏覽器會自動放開
function acquireLock(name) {
    if (!navigator.locks) return Promise.resolve(true);
    return new Promise((resolve) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), LOCK_WAIT_MS);
        navigator.locks.request(name, { signal: controller.signal }, () => {
            resolve(true);
            return new Promise(() => {}); // 開著頁面的期間一直保留
        }).catch(() => resolve(false));
    });
}

function openDatabase(name) {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

// name：資料庫名稱；多頁文件和證件正反面各用一個，互不影響。
// onSaveFailed(err)：沒辦法暫存時呼叫（例如手機空間不足）；連續失敗只通知一次，之後存成功再失敗才會再通知
export function createDraftStore(name, { onSaveFailed } = {}) {
    let hasFailed = false;
    const keys = new Map(); // 頁面內容 → 已經存好的 key；只寫入新的頁面，不用每次重寫全部
    let saved = [];         // 目前存在手機裡的頁面
    const ready = acquireLock(`${name}-draft`).then(owned => (owned ? openDatabase(name) : null));
    let queue = ready.catch(err => console.warn('無法暫存掃描結果', err));

    // 依序執行；失敗時只是沒有暫存，不影響掃描
    function run(task) {
        const result = queue.then(async () => {
            const db = await ready;
            return db ? task(db) : undefined;
        });
        queue = result.catch(err => console.warn('暫存掃描結果失敗', err));
        return queue;
    }

    function transaction(db, mode, task) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, mode);
            const getResult = task(tx.objectStore(STORE));
            tx.oncomplete = () => resolve(getResult?.());
            tx.onerror = tx.onabort = () => reject(tx.error);
        });
    }

    const clear = async (db) => {
        await transaction(db, 'readwrite', store => { store.clear(); });
        keys.clear();
        saved = [];
    };

    return {
        // 上次還沒匯出的圖片 { pages, details }；沒有或已經過期時 pages 是空陣列
        load: async () => await run(async (db) => {
            const entries = await transaction(db, 'readonly', (store) => {
                const names = store.getAllKeys(), values = store.getAll();
                return () => new Map(names.result.map((name, i) => [name, values.result[i]]));
            });
            if (!entries.size) return null;
            const meta = entries.get(META);
            if (!meta || isExpired(meta.savedAt)) {
                await clear(db);
                return null;
            }
            meta.order.forEach(key => keys.set(entries.get(key), key));
            saved = meta.order.map(key => entries.get(key));
            return { pages: [...saved], details: meta.details || {} };
        }) || { pages: [], details: {} },

        // 讓暫存和 pages 一致；空陣列代表刪除。details 是一起存的其他設定
        save(pages, details = {}) {
            const next = [...pages];
            const write = async (db) => {
                if (!next.length) return clear(db);
                const added = next.filter((page, i) => !keys.has(page) && next.indexOf(page) === i);
                const newKeys = new Map(added.map(page => [page, `page-${crypto.randomUUID()}`]));
                const order = next.map(page => keys.get(page) || newKeys.get(page));
                const removed = [...keys].filter(([page]) => !next.includes(page));
                await transaction(db, 'readwrite', (store) => {
                    newKeys.forEach((key, page) => store.put(page, key));
                    removed.forEach(([, key]) => store.delete(key));
                    store.put({ savedAt: Date.now(), order, details }, META);
                });
                removed.forEach(([page]) => keys.delete(page));
                newKeys.forEach((key, page) => keys.set(page, key));
                saved = next;
            };
            return run(async (db) => {
                try {
                    await write(db);
                    hasFailed = false;
                } catch (err) {
                    if (next.length && !hasFailed) onSaveFailed?.(err);
                    hasFailed = next.length > 0;
                    throw err;
                }
            });
        },

        // 這些頁面是否都已經存好，重新載入也不會消失
        isSaved: pages => pages.length === saved.length && pages.every((page, i) => page === saved[i])
    };
}
