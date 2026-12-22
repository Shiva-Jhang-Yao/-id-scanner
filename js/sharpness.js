// 以「邊緣有多寬」估計模糊程度。
// 在原始解析度取樣，不能先縮圖：縮圖會把模糊一起縮掉，糊的照片看起來也會很銳利。

const GRID = 4;             // 取 4x4 個區塊
const TILE = 240;           // 每個區塊的邊長 (px)
const BAND = 4;             // 每 4 列平均成一條掃描線，壓低感光雜訊
const MIN_CONTRAST = 40;    // 掃描線的明暗差要夠大才有參考價值
const MIN_EDGE = 25;
const MAX_EDGE_WIDTH = 60;  // 比這更寬的明暗變化是陰影，不是邊緣
const REVERSAL_TOLERANCE = 8;
const MIN_LINES = 20;

// 掃描線上是否有真正的邊緣（而不是只有緩慢的陰影漸層）。
// 反向幅度小於 REVERSAL_TOLERANCE 視為雜訊，不切斷區段
function hasEdge(line, n) {
    let dir = 0, start = 0, extreme = 0;
    const isEdge = () => Math.abs(line[extreme] - line[start]) >= MIN_EDGE
        && extreme - start <= MAX_EDGE_WIDTH;
    for (let i = 1; i < n; i++) {
        if (dir === 0) {
            const delta = line[i] - line[start];
            if (Math.abs(delta) > REVERSAL_TOLERANCE) {
                dir = Math.sign(delta);
                extreme = i;
            } else {
                start = i - Math.min(i, 8); // 平坦區：起點跟著往前移
            }
        } else if (dir * (line[i] - line[extreme]) >= 0) {
            extreme = i;
        } else if (dir * (line[extreme] - line[i]) > REVERSAL_TOLERANCE) {
            if (isEdge()) return true;
            start = extreme;
            extreme = i;
            dir = -dir;
        }
    }
    return dir !== 0 && isEdge();
}

// 理想邊緣經高斯模糊後，最大斜率 = 對比 / (σ√2π)，反推即得 σ。
// 用整條線的對比而不是單一邊緣的對比：手震時筆畫比晃動距離細，單一邊緣的對比會不完整
function lineSigma(line, n) {
    let min = Infinity, max = -Infinity, peak = 0;
    for (let i = 0; i < n; i++) {
        min = Math.min(min, line[i]);
        max = Math.max(max, line[i]);
        if (i > 0) peak = Math.max(peak, Math.abs(line[i] - line[i - 1]));
    }
    if (max - min < MIN_CONTRAST || !hasEdge(line, n)) return null;
    return (max - min) / (peak * 2.5066);
}

function lowerQuartile(values) {
    values.sort((a, b) => a - b);
    return values[Math.floor(values.length * 0.25)];
}

// 回傳模糊的 σ (像素)；邊緣太少、無法判斷時回傳 null
export function estimateBlurSigma(source, width, height) {
    const cols = Math.min(GRID, Math.max(1, Math.floor(width / TILE)));
    const rows = Math.min(GRID, Math.max(1, Math.floor(height / TILE)));
    const tw = Math.min(TILE, width), th = Math.min(TILE, height);
    const canvas = document.createElement('canvas');
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const gray = new Float32Array(tw * th);
    const raw = new Float32Array(Math.max(tw, th));
    const line = new Float32Array(Math.max(tw, th));
    const alongX = [], alongY = [];

    // step：沿掃描線前進；across：垂直方向，用來平均相鄰幾列
    const scan = (offset, step, across, n, out) => {
        for (let i = 0; i < n; i++) {
            let sum = 0;
            for (let k = 0; k < BAND; k++) sum += gray[offset + i * step + k * across];
            raw[i] = sum / BAND;
        }
        const at = i => raw[Math.max(0, Math.min(n - 1, i))];
        for (let i = 0; i < n; i++) {
            line[i] = (at(i - 2) + 4 * at(i - 1) + 6 * at(i) + 4 * at(i + 1) + at(i + 2)) / 16;
        }
        const sigma = lineSigma(line, n);
        if (sigma !== null) out.push(sigma);
    };

    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const x = Math.round((width - tw) * (c + 0.5) / cols);
            const y = Math.round((height - th) * (r + 0.5) / rows);
            ctx.drawImage(source, x, y, tw, th, 0, 0, tw, th);
            const px = ctx.getImageData(0, 0, tw, th).data;
            for (let i = 0, p = 0; p < gray.length; i += 4, p++) {
                gray[p] = px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;
            }
            for (let j = 0; j + BAND <= th; j += BAND) scan(j * tw, 1, tw, tw, alongX);
            for (let i = 0; i + BAND <= tw; i += BAND) scan(i, tw, 1, th, alongY);
        }
    }

    // 水平、垂直分開看：手震常只糊單一方向
    const sigmas = [alongX, alongY].filter(list => list.length >= MIN_LINES).map(lowerQuartile);
    if (!sigmas.length) return null;
    const sigma = Math.max(...sigmas);
    return Math.sqrt(Math.max(0, sigma * sigma - 1)); // 扣掉 [1 4 6 4 1] 平滑本身的 σ² (= 1)
}
