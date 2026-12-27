// 影像引擎在背景執行（worker）或主緒都能用的畫布工具

// worker 裡沒有 document；主緒一律用一般的 canvas，舊瀏覽器才能執行
export function createCanvas(width, height) {
    if (typeof document === 'undefined') return new OffscreenCanvas(width, height);
    return Object.assign(document.createElement('canvas'), { width, height });
}

// 把圖片（canvas、ImageBitmap 或 <img>）畫成指定大小，讀成 RGBA 的 Mat
export function readMat(cv, image, width = image.width, height = image.height, { quality = 'low' } = {}) {
    const ctx = createCanvas(width, height).getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = quality;
    ctx.drawImage(image, 0, 0, width, height);
    return cv.matFromImageData(ctx.getImageData(0, 0, width, height));
}

// RGBA 的 Mat → 圖片檔
export function encodeMat(mat, type, quality) {
    const canvas = createCanvas(mat.cols, mat.rows);
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(mat.data), mat.cols, mat.rows), 0, 0);
    if (canvas.convertToBlob) return canvas.convertToBlob({ type, quality });
    return new Promise((resolve, reject) => {
        canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('圖片輸出失敗'))), type, quality);
    });
}
