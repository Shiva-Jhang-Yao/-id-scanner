// 調整畫面的濾鏡：一鍵濾鏡（原色 / 文件 / 黑白 / 去陰影）和「更多調整」面板共用同一份設定。
// onChange()：使用者改了設定，需要重新處理

const SLIDERS = ['b', 'c', 's', 'denoise', 'sharp'];
const SLIDER_DELAY_MS = 200; // 滑桿停下來才處理
const DEFAULTS = {
    tone: 'none', // 'none' | 'binarize' | 'grayscale'
    chkShadow: false,
    chkWhiteBalance: false,
    chkCleanEdges: true,
    slider_b: 100,
    slider_c: 100,
    slider_s: 100,
    slider_denoise: 0,
    slider_sharp: 100
};

export function createFilterControls({ onChange }) {
    const byId = id => document.getElementById(id);
    const presets = [...document.querySelectorAll('#filterPresets [data-filter]')];
    let state = { ...DEFAULTS };
    let sliderTimer = null;

    function render() {
        for (const [id, value] of Object.entries(state)) {
            if (id.startsWith('chk')) byId(id).checked = value;
            if (id.startsWith('slider')) byId(id).value = value;
        }
        for (const id of SLIDERS) {
            const value = state[`slider_${id}`];
            byId(`val_${id}`).textContent = id === 'b' ? value : (value / 100).toFixed(1);
        }
        const active = state.tone !== 'none' ? state.tone : state.chkShadow ? 'shadow' : 'none';
        presets.forEach((button) => {
            const isActive = button.dataset.filter === active;
            button.classList.toggle('is-active', isActive);
            button.setAttribute('aria-pressed', String(isActive));
        });
        // 一鍵濾鏡看不出來的調整，在「更多調整」按鈕上標示
        const hasMore = Object.keys(DEFAULTS).some(key => key !== 'tone' && state[key] !== DEFAULTS[key]
            && !(key === 'chkShadow' && active === 'shadow'));
        byId('openFiltersBtn').classList.toggle('is-modified', hasMore);
    }

    function applyNow() {
        clearTimeout(sliderTimer);
        sliderTimer = null;
        onChange();
    }

    function setState(next) {
        clearTimeout(sliderTimer);
        sliderTimer = null;
        state = { ...next };
        render();
    }

    presets.forEach(button => button.addEventListener('click', () => {
        const { filter } = button.dataset;
        const next = { ...state, tone: filter === 'shadow' ? 'none' : filter, chkShadow: filter === 'shadow' };
        if (next.tone === state.tone && next.chkShadow === state.chkShadow) return;
        setState(next);
        onChange();
    }));
    for (const id of ['chkShadow', 'chkWhiteBalance', 'chkCleanEdges']) {
        byId(id).addEventListener('change', () => {
            setState({ ...state, [id]: byId(id).checked });
            onChange();
        });
    }
    for (const id of SLIDERS) {
        byId(`slider_${id}`).addEventListener('input', (e) => {
            setState({ ...state, [`slider_${id}`]: Number(e.target.value) });
            sliderTimer = setTimeout(applyNow, SLIDER_DELAY_MS);
        });
        // 手指放開就馬上處理，立刻按「下一步」才不會拿到舊的圖片
        byId(`slider_${id}`).addEventListener('change', () => {
            if (sliderTimer) applyNow();
        });
    }
    byId('resetFiltersBtn').addEventListener('click', () => {
        setState(DEFAULTS);
        onChange();
    });
    render();

    return {
        getState: () => state,
        setState,
        reset: () => setState(DEFAULTS),
        // 還原暫存的設定；舊版本留下、現在沒有的項目略過
        restore: saved => setState(Object.fromEntries(Object.entries(DEFAULTS).map(([key, value]) => [key, saved?.[key] ?? value]))),
        // 影像處理使用的參數
        getParams: () => ({
            whiteBalance: state.chkWhiteBalance,
            shadow: state.chkShadow,
            denoise: state.slider_denoise / 100,
            brightness: state.slider_b / 100,
            contrast: state.slider_c / 100,
            saturate: state.slider_s / 100,
            sharp: state.slider_sharp / 100,
            grayscale: state.tone === 'grayscale',
            binarize: state.tone === 'binarize',
            cleanEdges: state.chkCleanEdges
        })
    };
}
