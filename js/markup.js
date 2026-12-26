// 遮蓋個資與浮水印：把加註內容畫到裁切結果上（預覽與輸出共用，所見即所得）
//
// markup = {
//   boxes: [{ x, y, w, h }],                    // 遮蓋區塊，單位是影像像素
//   watermark: { text, date, size, opacity }    // text 為空字串 = 不加浮水印
// }

const WATERMARK_FONT = '"PingFang TC", "Noto Sans TC", "Noto Sans CJK TC", "Microsoft JhengHei", sans-serif';
const WATERMARK_ANGLE = -Math.PI / 7;

export function createEmptyMarkup() {
    return { boxes: [], watermark: { text: '', date: true, size: 5, opacity: 30 } };
}

export function hasMarkup({ boxes, watermark }) {
    return boxes.length > 0 || !!watermark.text.trim();
}

// 實際印出的浮水印文字；勾選日期時加上今天
export function getWatermarkLabel({ text, date }, today = new Date()) {
    const label = text.trim();
    if (!label || !date) return label;
    const pad = value => String(value).padStart(2, '0');
    return `${label} ${today.getFullYear()}/${pad(today.getMonth() + 1)}/${pad(today.getDate())}`;
}

// 斜向鋪滿整張。只蓋在空白處的浮水印很容易被裁掉或修掉
export function drawWatermark(ctx, width, height, watermark) {
    const label = getWatermarkLabel(watermark);
    if (!label) return;
    const fontSize = Math.sqrt(width * height) * watermark.size / 100;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(WATERMARK_ANGLE);
    ctx.font = `bold ${fontSize}px ${WATERMARK_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = fontSize * 0.08;
    ctx.globalAlpha = watermark.opacity / 100;
    ctx.strokeStyle = '#ffffff'; // 白邊讓深色證件上也看得到
    ctx.fillStyle = '#333333';

    const stepX = ctx.measureText(label).width + fontSize * 1.5;
    const stepY = fontSize * 3;
    const reach = Math.hypot(width, height) / 2;
    const rows = Math.ceil(reach / stepY);
    const cols = Math.ceil(reach / stepX) + 1;
    for (let row = -rows; row <= rows; row++) {
        const shift = row % 2 ? stepX / 2 : 0; // 每隔一行錯開，避免留下整排空白
        for (let col = -cols; col <= cols; col++) {
            const x = col * stepX + shift, y = row * stepY;
            ctx.strokeText(label, x, y);
            ctx.fillText(label, x, y);
        }
    }
    ctx.restore();
}

// 塗黑遮蓋區塊。邊界對齊整數像素，邊緣才不會變成半透明而透出底下的內容
export function fillBoxes(ctx, boxes) {
    ctx.fillStyle = '#000000';
    for (const { x, y, w, h } of boxes) {
        const left = Math.floor(x), top = Math.floor(y);
        ctx.fillRect(left, top, Math.ceil(x + w) - left, Math.ceil(y + h) - top);
    }
}

// source 是純黑白的 PNG、改完也還是純黑白時，維持小很多的 PNG；其他情況輸出 JPG
async function canvasToImage(canvas, source) {
    if (source.src.startsWith('data:image/png')) {
        const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
        const png = isBlackWhite(data) && await globalThis.imageFilters.encodeBlackWhitePng(data, canvas.width, canvas.height);
        if (png) return png;
    }
    return canvasToJpeg(canvas);
}

function isBlackWhite(rgba) {
    for (let i = 0; i < rgba.length; i += 4) {
        if ((rgba[i] !== 0 && rgba[i] !== 255) || rgba[i + 1] !== rgba[i] || rgba[i + 2] !== rgba[i]) return false;
    }
    return true;
}

function canvasToJpeg(canvas) {
    return new Promise((resolve, reject) => {
        canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('無法輸出圖片'))), 'image/jpeg', 0.95);
    });
}

// 影像順時針轉 90 度時，遮蓋區塊跟著轉到同一個位置。height 是轉之前的影像高度。
// 浮水印不用轉：重新畫上去，文字才會是正的
export function rotateMarkup({ boxes, watermark }, height) {
    return { boxes: boxes.map(({ x, y, w, h }) => ({ x: height - y - h, y: x, w: h, h: w })), watermark };
}

// 把影像順時針轉 turns 次 90 度，輸出新的圖片
export function rotateImage(image, turns) {
    const { naturalWidth, naturalHeight } = image;
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = turns % 2 ? [naturalHeight, naturalWidth] : [naturalWidth, naturalHeight];
    const ctx = canvas.getContext('2d');
    if (!ctx) return Promise.reject(new Error('無法建立畫布'));
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(turns * Math.PI / 2);
    ctx.drawImage(image, -naturalWidth / 2, -naturalHeight / 2);
    return canvasToImage(canvas, image);
}

// 輸出新的圖片。遮蓋處的像素直接改成黑色，原本的內容不會留在檔案裡
export function renderMarkup(image, markup) {
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return Promise.reject(new Error('無法建立畫布'));
    ctx.drawImage(image, 0, 0);
    drawWatermark(ctx, canvas.width, canvas.height, markup.watermark);
    fillBoxes(ctx, markup.boxes); // 最後才塗黑，確保完全不透明
    return canvasToImage(canvas, image);
}
