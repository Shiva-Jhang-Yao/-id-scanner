// 找出圖片裡一行一行的文字在哪裡（只找位置，不辨識內容），讓使用者點一下就能遮蓋。
//
// 作法：筆畫邊緣的明暗變化很密集 → 取出邊緣、去掉表格線 → 每個字的零件各成一塊
// → 高度相近又靠得近的合併成一行。橫書、直書（或轉了 90 度的證件）都適用。

const MAX_SIDE = 1400;         // 分析用的解析度；再大只會變慢
const MIN_EDGE = 22;           // 邊緣至少要有的明暗差，濾掉紙張紋理與防偽底紋
const MAX_LETTER_GAP = 0.8;    // 字距超過字高的 80% 就分成兩段，例如「姓名　王小明」
const MAX_LETTER_SIZE = 0.16;  // 比短邊的 16% 還高的不是文字（照片、色塊、外框）

// 多數文字的高度。依筆畫面積加權，紙上再多小髒點也不會把結果拉低
function typicalHeight(items) {
    const sorted = [...items].sort((a, b) => a.h - b.h);
    let remaining = sorted.reduce((sum, item) => sum + item.ink, 0) / 2;
    return sorted.find(item => (remaining -= item.ink) <= 0)?.h ?? 0;
}

function findLetters(cv, image, scale) {
    const mats = [];
    const newMat = () => {
        const mat = new cv.Mat();
        mats.push(mat);
        return mat;
    };
    const newKernel = (w, h) => {
        const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(w, h));
        mats.push(kernel);
        return kernel;
    };
    try {
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        const source = cv.imread(canvas);
        mats.push(source);

        const gray = newMat(), edges = newMat();
        cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);
        cv.GaussianBlur(gray, gray, new cv.Size(3, 3), 0);
        cv.morphologyEx(gray, edges, cv.MORPH_GRADIENT, newKernel(3, 3));

        // 門檻跟著附近最強的邊緣走：深色字旁邊的淡底紋不算，整片淡色的字仍找得到
        const strongest = newMat(), limit = newMat(), mask = newMat();
        const reach = Math.max(15, Math.round(Math.min(canvas.width, canvas.height) * 0.03)) | 1;
        cv.dilate(edges, strongest, newKernel(reach, reach));
        strongest.convertTo(limit, cv.CV_8U, 0.35);
        const minimum = new cv.Mat(limit.rows, limit.cols, cv.CV_8U, new cv.Scalar(MIN_EDGE));
        mats.push(minimum);
        cv.max(limit, minimum, limit);
        cv.compare(edges, limit, mask, cv.CMP_GT);

        // 去掉表格線與外框，否則整張表格會連成一塊
        const maxSize = Math.round(Math.min(canvas.width, canvas.height) * MAX_LETTER_SIZE);
        const rows = newMat(), columns = newMat();
        cv.morphologyEx(mask, rows, cv.MORPH_OPEN, newKernel(maxSize, 1));
        cv.morphologyEx(mask, columns, cv.MORPH_OPEN, newKernel(1, maxSize));
        for (const lines of [rows, columns]) {
            cv.dilate(lines, lines, newKernel(3, 3));
            cv.subtract(mask, lines, mask);
        }

        const labels = newMat(), stats = newMat(), centroids = newMat();
        const count = cv.connectedComponentsWithStats(mask, labels, stats, centroids, 8, cv.CV_32S);
        const letters = [];
        for (let i = 1; i < count; i++) {
            const [x, y, w, h, area] = stats.data32S.subarray(i * 5, i * 5 + 5);
            // 粗體字會黏成長長一條，所以只有長寬都太大的才不是文字
            if (Math.max(w, h) < 5 || Math.min(w, h) > maxSize || area < 10) continue;
            letters.push({ x, y, w, h, ink: area });
        }
        // 大而空的是色塊的外框，不是大字：大字的筆畫會佔掉不少面積
        const typical = typicalHeight(letters);
        return letters.filter(({ w, h, ink }) => Math.min(w, h) < typical * 2 || ink > w * h * 0.2);
    } finally {
        mats.forEach(mat => mat.delete());
    }
}

// 把同一行的字合併。先當成橫書處理；直書時由呼叫端把 x、y 對調
function groupIntoLines(letters) {
    const typical = typicalHeight(letters);
    // 「一」和「-」很扁，字的大小要看寬度
    const sizeOf = ({ w, h }) => Math.max(h, Math.min(w, typical));
    const sorted = letters.map((letter, index) => ({ ...letter, index, size: sizeOf(letter) })).sort((a, b) => a.x - b.x);
    const parent = sorted.map((_, i) => i);
    const extents = sorted.map(({ y, h }) => ({ top: y, bottom: y + h })); // 每一行目前的上下範圍
    const root = (i) => {
        while (parent[i] !== i) i = parent[i] = parent[parent[i]];
        return i;
    };
    const maxGap = Math.max(0, ...sorted.map(letter => letter.size)) * MAX_LETTER_GAP;
    const nearest = letters.map(() => Infinity); // 每個字到同一行下一個字的距離
    // 依左緣排序後，只要往右看到間距超過上限為止；很寬的字塊右邊可能還有字，所以用右緣計算
    for (let i = 0; i < sorted.length; i++) {
        const a = sorted[i];
        for (let j = i + 1; j < sorted.length; j++) {
            const b = sorted[j];
            const gap = b.x - (a.x + a.w);
            if (gap > maxGap) break;
            const overlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
            if (gap > Math.max(a.size, b.size) * MAX_LETTER_GAP || overlap < Math.min(a.h, b.h) * 0.6) continue;
            nearest[a.index] = Math.min(nearest[a.index], Math.max(0, gap));
            const from = root(j), to = root(i);
            if (from === to) continue;
            // 合併後明顯變高，代表其實是上下兩行被色塊或圖案連在一起
            const top = Math.min(extents[from].top, extents[to].top), bottom = Math.max(extents[from].bottom, extents[to].bottom);
            const tallest = Math.max(...[from, to].map(key => extents[key].bottom - extents[key].top), typical);
            if (bottom - top > tallest * 1.4) continue;
            parent[from] = to;
            extents[to] = { top, bottom };
        }
    }
    const lines = new Map();
    sorted.forEach((letter, i) => {
        const key = root(i);
        const line = lines.get(key);
        if (!line) {
            lines.set(key, { ...letter, letters: 1, largest: Math.max(letter.w, letter.h) });
            return;
        }
        const right = Math.max(line.x + line.w, letter.x + letter.w), bottom = Math.max(line.y + line.h, letter.y + letter.h);
        line.x = Math.min(line.x, letter.x);
        line.y = Math.min(line.y, letter.y);
        line.w = right - line.x;
        line.h = bottom - line.y;
        line.letters++;
        line.ink += letter.ink;
        line.largest = Math.max(line.largest, letter.w, letter.h);
    });
    return { lines: [...lines.values()], nearest };
}

const swapAxes = ({ x, y, w, h, ...rest }) => ({ ...rest, x: y, y: x, w: h, h: w });

// 回傳 [{ x, y, w, h }]，單位是原圖像素，已經往外留一點邊
export function findTextRegions(cv, image) {
    const { naturalWidth, naturalHeight } = image;
    const scale = Math.min(1, MAX_SIDE / Math.max(naturalWidth, naturalHeight));
    const letters = findLetters(cv, image, scale);
    const horizontal = groupIntoLines(letters);
    const vertical = groupIntoLines(letters.map(swapAxes));
    // 字和字的距離比行距近，所以看多數的字離左右比較近，還是離上下比較近
    const votes = letters.reduce((sum, _, i) => sum + Math.sign(horizontal.nearest[i] - vertical.nearest[i] || 0), 0);
    const isVertical = votes > letters.length * 0.05;
    const lines = isVertical ? vertical.lines : horizontal.lines;
    const width = (isVertical ? naturalHeight : naturalWidth) * scale;
    const height = (isVertical ? naturalWidth : naturalHeight) * scale;
    const touchesEdge = ({ x, y, w, h }) => x <= 2 || y <= 2 || x + w >= width - 2 || y + h >= height - 2;
    const typical = typicalHeight(lines);
    return lines
        .filter(line => line.h <= typical * 6) // 遠比其他文字高的是色塊或圖案
        .filter(line => line.largest >= typical * 0.4) // 整行都是小點，是髒點不是文字
        .filter(line => line.h >= 7 && (line.letters > 1 || line.w >= 7))
        .filter(line => line.letters > 1 || !touchesEdge(line)) // 圓角或裁切邊緣的殘影
        .map((line) => {
            const padding = Math.max(2, line.h * 0.15);
            const padded = { x: line.x - padding, y: line.y - padding, w: line.w + padding * 2, h: line.h + padding * 2 };
            const { x, y, w, h } = isVertical ? swapAxes(padded) : padded;
            const left = Math.max(0, x / scale), top = Math.max(0, y / scale);
            return {
                x: left,
                y: top,
                w: Math.min(naturalWidth, (x + w) / scale) - left,
                h: Math.min(naturalHeight, (y + h) / scale) - top
            };
        });
}
