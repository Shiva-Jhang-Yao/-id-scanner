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

// 把圖片畫成 width × height；turns 為順時針轉幾次 90 度，寬高是轉完之後的
export function drawTurned(ctx, image, width, height, turns = 0) {
    const [w, h] = turns % 2 ? [height, width] : [width, height];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(turns * Math.PI / 2);
    ctx.drawImage(image, -w / 2, -h / 2, w, h);
    ctx.restore();
}

const MAX_REGION_PIXELS = 16_000_000; // iPhone 的 canvas 上限是 1677 萬像素

// 只讀取四角附近的像素，不用把整張大照片放進記憶體。
// corners 是照片畫成 width × height 時的位置；回傳 { mat, corners }，corners 換算成 mat 裡的位置
export function readAroundCorners(cv, image, { corners, photoWidth, photoHeight, turns }) {
    const xs = corners.map(p => p.x), ys = corners.map(p => p.y);
    const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const margin = Math.ceil(size * 0.03) + 8; // 邊角修飾要比對框外的桌面
    const left = Math.max(0, Math.floor(Math.min(...xs)) - margin), top = Math.max(0, Math.floor(Math.min(...ys)) - margin);
    const width = Math.min(Math.ceil(photoWidth), Math.ceil(Math.max(...xs)) + margin) - left;
    const height = Math.min(Math.ceil(photoHeight), Math.ceil(Math.max(...ys)) + margin) - top;
    const scale = Math.min(1, Math.sqrt(MAX_REGION_PIXELS / (width * height)));
    const canvas = createCanvas(Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale)));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(scale, scale);
    ctx.translate(-left, -top);
    drawTurned(ctx, image, photoWidth, photoHeight, turns);
    return {
        mat: cv.matFromImageData(ctx.getImageData(0, 0, canvas.width, canvas.height)),
        corners: corners.map(({ x, y }) => ({ x: (x - left) * scale, y: (y - top) * scale }))
    };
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
