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
// choices: [{ value, label }]，第一個是主要按鈕。取消或關閉時回傳 null；canCancel 為 false 時不顯示取消按鈕
let closeOpenChoice = null;
export function askChoice(message, choices, { canCancel = true } = {}) {
    const dialog = document.getElementById('choiceDialog');
    if (!dialog.showModal) { // 舊瀏覽器
        return Promise.resolve(window.confirm(`${message}\n\n確定：${choices[0].label}\n取消：${choices[1].label}`)
            ? choices[0].value : choices[1].value);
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
        document.getElementById('choiceButtons').replaceChildren(...[...choices, ...(canCancel ? [{ value: null, label: '取消' }] : [])].map(({ value, label }, i) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label;
            button.className = i === 0 ? 'button-primary' : 'button-muted';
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

    applyBtn.onclick = () => {
        const unsaved = getUnsavedWork();
        if (unsaved && !window.confirm(`更新會重新載入頁面，${unsaved}會消失。確定要現在更新嗎？`)) return;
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
