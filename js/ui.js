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

export function registerServiceWorker(scriptUrl = './sw.js') {
    if (!('serviceWorker' in navigator)) return;

    window.addEventListener('load', () => {
        navigator.serviceWorker.register(scriptUrl)
            .then(() => console.log('✅ ServiceWorker 註冊成功'))
            .catch(err => console.log('❌ ServiceWorker 註冊失敗:', err));
    });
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
