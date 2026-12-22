// Safari (含所有 iPhone 瀏覽器) 預設不支援 ctx.filter，設定後會被直接忽略。
// 這裡用像素運算做出與 CSS brightness() → contrast() → saturate() 相同的效果當備援。

export const supportsCanvasFilter = (() => {
    const ctx = document.createElement('canvas').getContext('2d');
    return !!ctx && 'filter' in ctx;
})();

export function isNeutralFilter({ brightness, contrast, saturate, binarize }) {
    return brightness === 1 && contrast === 1 && saturate === 1 && !binarize;
}

// 直接修改傳入的 RGBA 陣列
export function applyFilterToPixels(data, { brightness, contrast, saturate, binarize }) {
    const clamp = v => (v < 0 ? 0 : v > 255 ? 255 : v);
    const tone = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
        tone[i] = clamp((clamp(i * brightness) - 127.5) * contrast + 127.5);
    }
    const finish = binarize ? v => clamp((clamp(v) - 127.5) * 5 + 127.5) : v => v;
    const s = saturate, t = 1 - saturate;

    for (let i = 0; i < data.length; i += 4) {
        const r = tone[data[i]], g = tone[data[i + 1]], b = tone[data[i + 2]];
        const luma = t * (0.213 * r + 0.715 * g + 0.072 * b);
        data[i] = finish(luma + s * r);
        data[i + 1] = finish(luma + s * g);
        data[i + 2] = finish(luma + s * b);
    }
}

// 把來源的一塊區域畫到 target canvas 並套用濾鏡
export function renderFiltered(target, source, { sx, sy, sw, sh }, width, height, params) {
    target.width = Math.max(1, Math.round(width));
    target.height = Math.max(1, Math.round(height));
    const ctx = target.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, target.width, target.height);
    const pixels = ctx.getImageData(0, 0, target.width, target.height);
    applyFilterToPixels(pixels.data, params);
    ctx.putImageData(pixels, 0, 0);
    return target;
}
