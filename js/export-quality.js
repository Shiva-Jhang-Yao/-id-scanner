// 匯出時的檔案大小。掃描結果一律保留原本的畫質，只有匯出時才縮小，所以隨時可以換，不用重新裁切

import { loadImageFromDataUrl } from './pdf-export.js';

const STORAGE_KEY = 'exportQuality';
// maxSide：長邊最多幾像素；A4 的 2000 像素約 170 dpi、1754 像素約 150 dpi
const QUALITIES = {
    high: null,
    normal: { maxSide: 2000, quality: 0.8 },
    small: { maxSide: 1754, quality: 0.7 }
};

export const getDataUrlBytes = dataUrl => Math.floor((dataUrl.length - dataUrl.indexOf(',') - 1) * 3 / 4);

export function getExportSize(width, height, maxSide) {
    const scale = Math.min(1, maxSide / Math.max(width, height));
    return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

// 回傳 data URL。「文件」濾鏡的結果是 PNG，要存成 JPG 檔時用 asJpeg 轉換
export async function compressImage(dataUrl, name, { asJpeg = false } = {}) {
    const mustConvert = asJpeg && !dataUrl.startsWith('data:image/jpeg');
    const options = QUALITIES[name] || (mustConvert ? { maxSide: Infinity, quality: 0.95 } : null);
    if (!options) return dataUrl;
    const image = await loadImageFromDataUrl(dataUrl);
    const canvas = document.createElement('canvas');
    Object.assign(canvas, getExportSize(image.naturalWidth, image.naturalHeight, options.maxSide));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high'; // 縮小時細字才不會出現鋸齒
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const result = canvas.toDataURL('image/jpeg', options.quality);
    canvas.width = canvas.height = 0; // 立刻釋放記憶體，頁數多時才不會不夠用
    return result.startsWith('data:image/jpeg') && (mustConvert || result.length < dataUrl.length) ? result : dataUrl;
}

// 一張一張處理，避免同時解開很多張大圖
export async function compressImages(dataUrls, name) {
    const results = [];
    for (const dataUrl of dataUrls) results.push(await compressImage(dataUrl, name));
    return results;
}

// 每個匯出的地方都有同樣的選項，選一次全部一起改，並記住上次的選擇
export function createQualityPicker({ onChange }) {
    const buttons = [...document.querySelectorAll('[data-quality]')];
    const select = document.getElementById('pagesQuality');
    let current = 'high';
    try {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (Object.hasOwn(QUALITIES, stored ?? '')) current = stored;
    } catch (_) {}

    function render() {
        select.value = current;
        buttons.forEach((button) => {
            const isActive = button.dataset.quality === current;
            button.classList.toggle('is-active', isActive);
            button.setAttribute('aria-pressed', String(isActive));
        });
    }
    function setCurrent(name) {
        if (name === current) return;
        current = name;
        try {
            localStorage.setItem(STORAGE_KEY, name);
        } catch (_) {}
        render();
        onChange();
    }
    buttons.forEach(button => button.addEventListener('click', () => setCurrent(button.dataset.quality)));
    select.addEventListener('change', () => setCurrent(select.value));
    render();
    return { get: () => current };
}
