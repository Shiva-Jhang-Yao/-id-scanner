export function waitForPaint() {
    return new Promise(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
    });
}

export function setStatusPanel(panel, titleEl, messageEl, title, message, state = 'loading') {
    if (!panel) return;
    if (titleEl) titleEl.textContent = title;
    if (messageEl) messageEl.textContent = message;
    panel.classList.add('is-visible');
    panel.classList.toggle('done', state === 'done');
    panel.setAttribute('aria-hidden', 'false');
}

export function hideStatusPanel(panel) {
    if (!panel) return;
    panel.classList.remove('is-visible', 'done');
    panel.setAttribute('aria-hidden', 'true');
}

// 幾秒後自動消失的提示，不需要使用者回應。action（選用）：{ label, onClick }，例如「復原」，會顯示久一點
let toastTimer = null;
let toastHasAction = false;
export function showToast(message, action = null) {
    const toast = document.getElementById('appToast');
    const text = document.createElement('span');
    text.className = 'snap-toast-text';
    text.textContent = message;
    toast.replaceChildren(text);
    toastHasAction = !!action;
    if (action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'snap-toast-action';
        button.textContent = action.label;
        button.addEventListener('click', () => {
            hideToast();
            action.onClick();
        });
        toast.append(button);
    }
    toast.classList.remove('is-hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, action ? 7000 : 3500);
}
function hideToast() {
    clearTimeout(toastTimer);
    toastHasAction = false;
    document.getElementById('appToast').classList.add('is-hidden');
}
// 畫面或內容已經換了，提示上的按鈕不再適用
export function dismissToastAction() {
    if (toastHasAction) hideToast();
}

// 讓使用者從幾個明確的選項挑一個（confirm 只有「確定 / 取消」，意思容易弄錯）。
// choices: [{ value, label, isDanger }]，第一個是主要按鈕，isDanger 會丟掉東西。取消或關閉時回傳 null；canCancel 為 false 時不顯示取消按鈕
let closeOpenChoice = null;
export function askChoice(message, choices, { canCancel = true } = {}) {
    const dialog = document.getElementById('choiceDialog');
    if (!dialog.showModal) { // 舊瀏覽器
        return Promise.resolve(window.confirm(`${message}\n\n確定：${choices[0].label}\n取消：${choices[1]?.label ?? '取消'}`)
            ? choices[0].value : choices[1]?.value ?? null);
    }
    closeChoice();
    return new Promise((resolve) => {
        const finish = (value) => {
            if (closeOpenChoice !== cancel) return;
            closeOpenChoice = null;
            resolve(value); // 緊接在點按之後，之後才能開啟相機
            dialog.close();
        };
        const cancel = () => finish(null);
        closeOpenChoice = cancel;
        document.getElementById('choiceMessage').textContent = message;
        document.getElementById('choiceButtons').replaceChildren(...[...choices, ...(canCancel ? [{ value: null, label: '取消' }] : [])].map(({ value, label, isDanger }, i) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label;
            button.className = isDanger ? 'button-danger' : i === 0 ? 'button-primary' : 'button-muted';
            button.addEventListener('click', () => finish(value));
            return button;
        }));
        dialog.onclose = () => { if (!dialog.open) cancel(); }; // Esc 或手機返回鍵
        dialog.showModal();
    });
}
export function closeChoice() {
    closeOpenChoice?.();
}
export const isChoiceOpen = () => !!closeOpenChoice;

const hasDialog = () => !!document.getElementById('choiceDialog').showModal;

// 只有一個按鈕的通知；使用者看完後才繼續的流程要 await
export async function showNotice(message) {
    if (!hasDialog()) return window.alert(message);
    await askChoice(message, [{ value: true, label: '知道了' }], { canCancel: false });
}

// 確認後才做的事。confirm、cancel 是按鈕文字，要直接寫出按了會怎樣。
// keepsData：不會丟掉東西，確認的按鈕就是主要按鈕；否則主要按鈕是留下來，避免按錯
export async function askConfirm({ message, confirm, cancel = '取消', keepsData = false }) {
    if (!hasDialog()) return window.confirm(message);
    const yes = { value: true, label: confirm, isDanger: !keepsData }, no = { value: false, label: cancel };
    return !!await askChoice(message, keepsData ? [yes, no] : [no, yes], { canCancel: false });
}

// 需要時先確認再執行：confirmation 是 askConfirm() 的參數，不用確認時是 null。
// 已經執行回傳 true；還在等使用者決定回傳 false，畫面先維持原樣
export function runAfterConfirm(confirmation, action) {
    if (!confirmation) {
        action();
        return true;
    }
    askConfirm(confirmation).then(confirmed => confirmed && action());
    return false;
}

const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

// 註冊 Service Worker；新版下載完成、等待啟用時呼叫 onUpdateReady(applyUpdate)。
// applyUpdate() 會啟用新版並重新載入頁面。
export function registerServiceWorker(scriptUrl = './sw.js', { onUpdateReady } = {}) {
    if (!('serviceWorker' in navigator)) return;

    const applyUpdate = (registration) => {
        // 新版可能已被其他分頁啟用，這時直接重新載入即可
        if (!registration.waiting) {
            window.location.reload();
            return;
        }
        navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
        registration.waiting.postMessage({ type: 'SKIP_WAITING' });
    };

    const watchForUpdate = (registration) => {
        const notify = () => {
            // 沒有 controller 代表這是第一次安裝，不是更新
            if (registration.waiting && navigator.serviceWorker.controller) {
                onUpdateReady?.(() => applyUpdate(registration));
            }
        };
        const track = (worker) => worker?.addEventListener('statechange', () => {
            if (worker.state === 'installed') notify();
        });

        notify(); // 上次已下載好、還沒啟用的新版
        track(registration.installing);
        registration.addEventListener('updatefound', () => track(registration.installing));

        // 瀏覽器只在開啟頁面時檢查更新；PWA 常駐背景時不會重新開啟，切回來時補檢查
        let lastCheck = Date.now();
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState !== 'visible') return;
            if (Date.now() - lastCheck < UPDATE_CHECK_INTERVAL_MS) return;
            lastCheck = Date.now();
            registration.update().catch(() => {}); // 離線時檢查失敗是正常的
        });
    };

    window.addEventListener('load', () => {
        navigator.serviceWorker.register(scriptUrl)
            .then(registration => {
                console.log('✅ ServiceWorker 註冊成功');
                watchForUpdate(registration);
            })
            .catch(err => console.log('❌ ServiceWorker 註冊失敗:', err));
    });
}

// 「有新版本」提示。getUnsavedWork() 回傳重新載入會遺失的內容說明，沒有則回傳空字串
export function showUpdateToast(applyUpdate, getUnsavedWork) {
    const toast = document.getElementById('updateToast');
    const applyBtn = document.getElementById('updateToastApply');
    const laterBtn = document.getElementById('updateToastLater');

    applyBtn.onclick = async () => {
        const unsaved = getUnsavedWork();
        if (unsaved && !await askConfirm({ message: `更新會重新載入頁面，${unsaved}會消失。`, confirm: '放棄並更新', cancel: '先不要更新' })) return;
        applyBtn.disabled = true;
        applyBtn.textContent = '更新中…';
        applyUpdate();
    };
    laterBtn.onclick = () => toast.classList.add('is-hidden');
    toast.classList.remove('is-hidden');
}

// 載入 OpenCV.js 並等 WASM 初始化完成。
// 網路慢只會觸發 onSlow 提示、不會放棄；只有 script 真的載入失敗才算 onError。
export function loadOpenCv(src, { onReady, onError, onSlow, slowMs = 30000 } = {}) {
    const slowTimer = setTimeout(() => onSlow?.(), slowMs);
    const ready = () => {
        clearTimeout(slowTimer);
        onReady?.();
    };

    const script = document.createElement('script');
    script.async = true;
    script.src = src;
    script.onload = () => {
        if (window.cv?.Mat) ready();
        else window.cv.onRuntimeInitialized = ready;
    };
    script.onerror = () => {
        clearTimeout(slowTimer);
        onError?.(new Error(`載入失敗：${src}`));
    };
    document.head.appendChild(script);
}

// 讓圖片像按鈕一樣可以點，也可以用鍵盤操作
export function makeImageButton(image, onClick) {
    image.tabIndex = 0;
    image.setAttribute('role', 'button');
    image.addEventListener('click', onClick);
    image.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        image.click();
    });
}
