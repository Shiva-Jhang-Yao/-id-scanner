import { createDetectionMatFromImage, disposeCvResources } from './opencv.js';

// 文件邊界偵測
// 1. 把紙上的文字、表格抹平，在數種邊緣門檻下找出候選四邊形
// 2. 沿四邊精修成直線再求交點，圓角證件也能得到正確的角點
// 3. 檢查四邊內外是否真的有明暗或顏色落差，從中挑出最外層的紙邊
// 4. 旁邊的紙邊一路延伸到照片外緣時，代表那一側沒拍到，框要延伸到照片外緣，才不會切掉文字

const MIN_AREA_RATIO = 0.02;
const MAX_AREA_RATIO = 0.98;
const MIN_STEP = 5;            // 紙邊內外至少要差幾階 (0~255)
const MAX_LINES_PER_GROUP = 10;
const CONFIDENT_SCORE = 0.85;  // 到這個分數就不再試其他演算法
const GRID_CHANGES = 6;        // 一條線的兩側都至少變色這麼多次，就是格紋桌巾的格線
const MIN_SCORE = 0.72;        // 低於這個分數多半是文字區塊湊出來的，寧可讓使用者手動調整

const polygonArea = quad => Math.abs(quad.reduce((sum, p, i) => {
    const q = quad[(i + 1) % quad.length];
    return sum + p.x * q.y - q.x * p.y;
}, 0)) / 2;

const centerOf = quad => ({
    x: quad.reduce((sum, p) => sum + p.x, 0) / quad.length,
    y: quad.reduce((sum, p) => sum + p.y, 0) / quad.length
});

// 順時針排序，從最靠近左上的角開始
export function orderClockwise(quad) {
    const c = centerOf(quad);
    const sorted = [...quad].sort((a, b) => Math.atan2(a.y - c.y, a.x - c.x) - Math.atan2(b.y - c.y, b.x - c.x));
    const first = sorted.reduce((best, p, i) => (p.x + p.y < sorted[best].x + sorted[best].y ? i : best), 0);
    return [...sorted.slice(first), ...sorted.slice(0, first)];
}

// 直線以「一點 + 單位方向」表示
function intersect(a, b) {
    const den = a.dx * b.dy - a.dy * b.dx;
    if (Math.abs(den) < 1e-6) return null;
    const t = ((b.x - a.x) * b.dy - (b.y - a.y) * b.dx) / den;
    return { x: a.x + a.dx * t, y: a.y + a.dy * t };
}

// 形狀合理程度 0~1：四角要接近直角、對邊要接近等長；不合理回傳 0
function shapeScore(quad, w, h) {
    const area = polygonArea(quad) / (w * h);
    if (!(area >= MIN_AREA_RATIO && area <= MAX_AREA_RATIO)) return 0;
    const margin = Math.max(w, h) * 0.02;
    if (quad.some(p => p.x < -margin || p.y < -margin || p.x > w + margin || p.y > h + margin)) return 0;

    const sides = quad.map((p, i) => {
        const q = quad[(i + 1) % 4];
        const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
        return { len, dx: (q.x - p.x) / len, dy: (q.y - p.y) / len };
    });
    let turn = 0;
    for (let i = 0; i < 4; i++) {
        const a = sides[i], b = sides[(i + 1) % 4];
        const cross = a.dx * b.dy - a.dy * b.dx;
        if (cross < 0.7) return 0; // 角度超出約 45~135 度，或不是凸四邊形
        turn += cross;
    }
    const pair = (a, b) => Math.min(a.len, b.len) / Math.max(a.len, b.len);
    const symmetry = Math.min(pair(sides[0], sides[2]), pair(sides[1], sides[3]));
    if (symmetry < 0.45) return 0;
    return (turn / 4) * (0.5 + 0.5 * symmetry);
}

// 有一邊貼著照片外緣：外側沒有畫面可以比對，通常是照片本身的邊框
function hugsFrame(p, q, w, h) {
    const m = Math.max(6, Math.min(w, h) * 0.012);
    return (p.x < m && q.x < m) || (p.y < m && q.y < m)
        || (p.x > w - m && q.x > w - m) || (p.y > h - m && q.y > h - m);
}
const touchesFrame = (quad, w, h) => quad.some((p, i) => hugsFrame(p, quad[(i + 1) % 4], w, h));

// 照片的四個外緣；用來當作沒拍到的那一側
const frameLines = (w, h) => [
    { x: w / 2, y: 0, dx: 1, dy: 0 }, { x: w / 2, y: h, dx: 1, dy: 0 },
    { x: 0, y: h / 2, dx: 0, dy: 1 }, { x: w, y: h / 2, dx: 0, dy: 1 }
].map(line => ({ ...line, isFrame: true }));

// 使用者會把文件放在畫面中間並盡量拍大，用來排除桌上的其他小東西
function framingScore(quad, w, h) {
    const c = centerOf(quad);
    const offCenter = Math.hypot((c.x - w / 2) / w, (c.y - h / 2) / h); // 0 = 正中央
    return (1 - 0.5 * Math.min(1, offCenter * 1.6)) * sizeScore(quad, w, h);
}
const sizeScore = (quad, w, h) => 0.7 + 0.3 * Math.min(1, polygonArea(quad) / (w * h) / 0.1);

// 在縮圖上取樣的工具；img = { data (RGB), w, h }
// Mat.data 直接指向 WASM 記憶體；之後只要記憶體擴充，它就會失效、讀不到任何值。
// 需要保留到其他 OpenCV 運算之後的資料，要先複製一份。
function copyPixels(mat) {
    return new Uint8Array(mat.data);
}

function createSampler({ data, w, h }) {
    const offset = (x, y) => {
        const px = x < 0 ? 0 : x > w - 1 ? w - 1 : Math.round(x);
        const py = y < 0 ? 0 : y > h - 1 ? h - 1 : Math.round(y);
        return (py * w + px) * 3;
    };
    // 兩點的顏色差，取差最多的色版（顏色不同但亮度相近時也看得出來）
    const diff = (x1, y1, x2, y2) => {
        const a = offset(x1, y1), b = offset(x2, y2);
        return Math.max(Math.abs(data[a] - data[b]), Math.abs(data[a + 1] - data[b + 1]), Math.abs(data[a + 2] - data[b + 2]));
    };
    // 直線兩側的落差：各取離線 3px 與 5px 的平均，細線（表格框）兩側相同，落差會是 0
    const step = (x, y, nx, ny) => {
        const a1 = offset(x + nx * 3, y + ny * 3), a2 = offset(x + nx * 5, y + ny * 5);
        const b1 = offset(x - nx * 3, y - ny * 3), b2 = offset(x - nx * 5, y - ny * 5);
        let best = 0;
        for (let c = 0; c < 3; c++) {
            const d = Math.abs(data[a1 + c] + data[a2 + c] - data[b1 + c] - data[b2 + c]) / 2;
            if (d > best) best = d;
        }
        return best;
    };
    const brightness = (x, y) => {
        const o = offset(x, y);
        return (data[o] + data[o + 1] + data[o + 2]) / 3;
    };
    return { diff, step, brightness };
}

function sideSupport(sampler, p, q, samples, minStep, from = 0.1, to = 0.9) { // 預設避開圓角
    const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    const nx = -(q.y - p.y) / len, ny = (q.x - p.x) / len;
    let hits = 0;
    for (let k = 0; k < samples; k++) {
        const t = from + (to - from) * k / (samples - 1);
        if (sampler.step(p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t, nx, ny) >= minStep) hits++;
    }
    return hits / samples;
}

function quadSupport(sampler, quad, samples, minStep) {
    const sides = quad.map((p, i) => sideSupport(sampler, p, quad[(i + 1) % 4], samples, minStep));
    return { min: Math.min(...sides), mean: (sides[0] + sides[1] + sides[2] + sides[3]) / 4 };
}

// 沿著一條邊看兩側的亮度。direction：-1~1，整條都是同一側比較亮時接近 1 或 -1；
// isGridLine：兩側都一直變色，是格紋桌巾的格線。紙邊的內側是紙，不會一直變色
function describeSide(sampler, p, q, from = 0.1, to = 0.9) {
    const samples = 40;
    const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    const nx = -(q.y - p.y) / len, ny = (q.x - p.x) / len;
    let sum = 0;
    const last = [null, null], changes = [0, 0];
    for (let k = 0; k < samples; k++) {
        const t = from + (to - from) * k / (samples - 1);
        const x = p.x + (q.x - p.x) * t, y = p.y + (q.y - p.y) * t;
        const sides = [sampler.brightness(x + nx * 4, y + ny * 4), sampler.brightness(x - nx * 4, y - ny * 4)];
        if (Math.abs(sides[0] - sides[1]) >= MIN_STEP) sum += Math.sign(sides[0] - sides[1]);
        sides.forEach((value, i) => {
            if (last[i] === null) last[i] = value;
            else if (Math.abs(value - last[i]) >= MIN_STEP * 2) { changes[i]++; last[i] = value; }
        });
    }
    return { direction: sum / samples, isGridLine: Math.min(...changes) >= GRID_CHANGES };
}

const hasGridLine = (sampler, quad) => quad.some((p, i) => describeSide(sampler, p, quad[(i + 1) % 4]).isGridLine);

// 在邊的附近重新找最貼合的直線。每個取樣點的強度有上限，
// 淡淡的紙邊才不會輸給旁邊深色的印刷圖案
function refineSide(sampler, p, q, range) {
    const samples = 36;
    const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    const dx = (q.x - p.x) / len, dy = (q.y - p.y) / len;
    const nx = -dy, ny = dx;
    const size = range * 2 + 1;
    const grad = new Float32Array(samples * size);
    const ts = new Float32Array(samples);
    for (let k = 0; k < samples; k++) {
        const t = ts[k] = 0.1 + 0.8 * k / (samples - 1);
        const x = p.x + (q.x - p.x) * t, y = p.y + (q.y - p.y) * t;
        for (let o = 0; o < size; o++) {
            const d = o - range;
            grad[k * size + o] = sampler.diff(x + nx * (d + 1), y + ny * (d + 1), x + nx * (d - 1), y + ny * (d - 1));
        }
    }
    const cap = 14;
    let best = -1, bestA = range, bestB = range;
    for (let a = 0; a < size; a++) {
        for (let b = 0; b < size; b++) {
            let sum = 0;
            for (let k = 0; k < samples; k++) {
                const g = grad[k * size + Math.round(a + (b - a) * ts[k])];
                sum += g > cap ? cap : g;
            }
            if (sum > best) { best = sum; bestA = a; bestB = b; }
        }
    }
    // 次像素：用每個取樣點附近的梯度重心做最小平方擬合
    let n = 0, st = 0, so = 0, stt = 0, sto = 0;
    for (let k = 0; k < samples; k++) {
        const center = Math.round(bestA + (bestB - bestA) * ts[k]);
        let weight = 0, moment = 0;
        for (let o = Math.max(0, center - 2); o <= Math.min(size - 1, center + 2); o++) {
            const g = grad[k * size + o];
            weight += g;
            moment += g * (o - range);
        }
        if (weight < MIN_STEP) continue;
        const o = moment / weight;
        n++; st += ts[k]; so += o; stt += ts[k] * ts[k]; sto += ts[k] * o;
    }
    let a = bestA - range, slope = bestB - bestA;
    const den = n * stt - st * st;
    if (n >= samples / 2 && den > 1e-6) {
        slope = (n * sto - st * so) / den;
        a = (so - slope * st) / n;
    }
    const x1 = p.x + nx * a, y1 = p.y + ny * a;
    const x2 = q.x + nx * (a + slope), y2 = q.y + ny * (a + slope);
    const l = Math.hypot(x2 - x1, y2 - y1) || 1;
    return { x: x1, y: y1, dx: (x2 - x1) / l, dy: (y2 - y1) / l };
}

function refineQuad(sampler, quad, range) {
    const lines = quad.map((p, i) => refineSide(sampler, p, quad[(i + 1) % 4], range));
    const corners = lines.map((line, i) => intersect(lines[(i + 3) % 4], line));
    return corners.every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y)) ? corners : null;
}

// outer 是否把 inner 包住（容許少許誤差）而且比較大
function encloses(outer, inner, tolerance, minGrowth = 1.06) {
    if (polygonArea(outer) < polygonArea(inner) * minGrowth) return false;
    return outer.every((p, i) => {
        const q = outer[(i + 1) % 4];
        const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
        return inner.every(pt => ((q.x - p.x) * (pt.y - p.y) - (q.y - p.y) * (pt.x - p.x)) / len > -tolerance);
    });
}

// ---------- 候選：直線 ----------

// 合併幾乎重疊的線段，回傳依總長度排序的直線
function mergeSegments(segments, w, h) {
    const cx = w / 2, cy = h / 2;
    const maxGap = Math.max(3, Math.min(w, h) * 0.008);
    const lines = [];
    const sorted = segments.map(s => {
        const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1) || 1;
        return { x: (s.x1 + s.x2) / 2, y: (s.y1 + s.y2) / 2, dx: (s.x2 - s.x1) / len, dy: (s.y2 - s.y1) / len, len };
    }).sort((a, b) => b.len - a.len);
    for (const s of sorted) {
        const same = lines.find(l => Math.abs(l.dx * s.dy - l.dy * s.dx) < 0.05
            && Math.abs((s.x - l.x) * l.dy - (s.y - l.y) * l.dx) < maxGap);
        if (same) same.weight += s.len;
        else lines.push({ ...s, weight: s.len });
    }
    return lines.sort((a, b) => b.weight - a.weight)
        .map(l => ({ ...l, rho: (cx - l.x) * l.dy - (cy - l.y) * l.dx }));
}

function houghSegments(cv, edges, w, h) {
    const found = new cv.Mat();
    try {
        const minSide = Math.min(w, h);
        cv.HoughLinesP(edges, found, 1, Math.PI / 180, 40, Math.max(30, minSide * 0.1), minSide * 0.03);
        const segments = [];
        for (let i = 0; i < found.rows; i++) {
            const [x1, y1, x2, y2] = found.data32S.subarray(i * 4, i * 4 + 4);
            segments.push({ x1, y1, x2, y2 });
        }
        return segments;
    } finally {
        found.delete();
    }
}

const houghLines = (cv, edges, w, h) => mergeSegments(houghSegments(cv, edges, w, h), w, h);

// 隨機抽兩點連線，數有多少邊緣點落在線上；只採計顏色變化方向與直線垂直的點，雜訊大多會被排除
function ransacLines(edges, gray, w, h) {
    const e = edges.data, g = gray.data;
    const all = [];
    for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
            const o = y * w + x;
            if (!e[o]) continue;
            const gx = g[o + 1] - g[o - 1], gy = g[o + w] - g[o - w];
            const mag = Math.hypot(gx, gy);
            if (mag > 0) all.push({ x, y, gx: gx / mag, gy: gy / mag });
        }
    }
    if (all.length < 100) return [];
    const stride = Math.max(1, all.length / 5000);
    let remaining = [];
    for (let i = 0; i < all.length; i += stride) remaining.push(all[Math.floor(i)]);

    const maxDist = Math.max(1.5, Math.min(w, h) * 0.003);
    const minInliers = Math.max(12, Math.min(w, h) * 0.1 / stride);
    const minDot = 0.92; // 約 23 度以內
    const segments = [];
    for (let round = 0; round < 16 && remaining.length >= minInliers; round++) {
        const size = remaining.length;
        const onLine = (pt, l) => Math.abs(l.nx * pt.x + l.ny * pt.y + l.c) < maxDist
            && Math.abs(l.nx * pt.gx + l.ny * pt.gy) > minDot;
        let best = null, bestCount = 0;
        for (let it = 0, tested = 0; it < 4000 && tested < 150; it++) {
            const a = remaining[Math.floor(Math.random() * size)], b = remaining[Math.floor(Math.random() * size)];
            const len = Math.hypot(b.x - a.x, b.y - a.y);
            if (len < 20) continue;
            const line = { nx: -(b.y - a.y) / len, ny: (b.x - a.x) / len };
            line.c = -(line.nx * a.x + line.ny * a.y);
            if (!onLine(a, line) || !onLine(b, line)) continue;
            tested++;
            let count = 0;
            for (let m = 0; m < size; m++) if (onLine(remaining[m], line)) count++;
            if (count > bestCount) { bestCount = count; best = line; }
        }
        if (!best || bestCount < minInliers) break;
        const inliers = remaining.filter(pt => onLine(pt, best));
        remaining = remaining.filter(pt => !onLine(pt, best));
        const along = inliers.map(pt => pt.x * best.ny - pt.y * best.nx).sort((a, b) => a - b);
        const from = along[Math.floor(along.length * 0.05)], to = along[Math.floor(along.length * 0.95)];
        const at = t => ({ x: best.ny * t - best.nx * best.c, y: -best.nx * t - best.ny * best.c });
        const p = at(from), q = at(to);
        segments.push({ x1: p.x, y1: p.y, x2: q.x, y2: q.y });
    }
    return mergeSegments(segments, w, h);
}

// 依主要方向把直線分成兩組，兩兩組成四邊形（文件斜放 45 度也可以）
function quadsFromLines(lines, w, h) {
    let sin = 0, cos = 0;
    for (const l of lines) {
        const angle = Math.atan2(l.dy, l.dx) * 4;
        sin += Math.sin(angle) * l.weight;
        cos += Math.cos(angle) * l.weight;
    }
    const main = Math.atan2(sin, cos) / 4;
    const mx = Math.cos(main), my = Math.sin(main);
    const groupA = [], groupB = [];
    for (const l of lines) {
        const group = Math.abs(l.dx * mx + l.dy * my) > Math.SQRT1_2 ? groupA : groupB;
        if (group.length < MAX_LINES_PER_GROUP) group.push(l);
    }
    const quads = [];
    for (let i = 0; i < groupA.length - 1; i++) {
        for (let j = i + 1; j < groupA.length; j++) {
            for (let k = 0; k < groupB.length - 1; k++) {
                for (let l = k + 1; l < groupB.length; l++) {
                    const quad = [
                        intersect(groupA[i], groupB[k]), intersect(groupA[i], groupB[l]),
                        intersect(groupA[j], groupB[l]), intersect(groupA[j], groupB[k])
                    ];
                    if (quad.some(p => !p)) continue;
                    const ordered = orderClockwise(quad);
                    if (shapeScore(ordered, w, h) > 0) quads.push(ordered);
                }
            }
        }
    }
    return quads;
}

// ---------- 候選：外框 ----------

function quadsFromContours(cv, edges, w, h) {
    const quads = [];
    const kernel = cv.Mat.ones(3, 3, cv.CV_8U);
    const thick = new cv.Mat(), hierarchy = new cv.Mat();
    const contours = new cv.MatVector();
    try {
        cv.dilate(edges, thick, kernel); // 補起輪廓的小缺口
        cv.findContours(thick, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
        const hulls = [];
        for (let i = 0; i < contours.size(); i++) {
            const contour = contours.get(i);
            const box = cv.boundingRect(contour);
            if (box.width * box.height >= w * h * MIN_AREA_RATIO) {
                const hull = new cv.Mat();
                cv.convexHull(contour, hull);
                hulls.push({ hull, area: cv.contourArea(hull) });
            }
            contour.delete();
        }
        hulls.sort((a, b) => b.area - a.area);
        hulls.slice(0, 12).forEach(({ hull }) => {
            const length = cv.arcLength(hull, true);
            // 圓角會多出幾個頂點，逐步放寬到剩四個
            for (let eps = 0.01; eps <= 0.08; eps += 0.01) {
                const approx = new cv.Mat();
                cv.approxPolyDP(hull, approx, eps * length, true);
                const quad = approx.rows === 4
                    ? [0, 1, 2, 3].map(k => ({ x: approx.data32S[k * 2], y: approx.data32S[k * 2 + 1] })) : null;
                approx.delete();
                if (quad) {
                    const ordered = orderClockwise(quad);
                    if (shapeScore(ordered, w, h) > 0) quads.push(ordered);
                    break;
                }
            }
        });
        hulls.forEach(({ hull }) => hull.delete());
        return quads;
    } finally {
        disposeCvResources(kernel, thick, hierarchy, contours);
    }
}

// 用少量取樣粗篩：留下四邊最明顯的，以及面積最大的。
// 卡片內部的表格線能組出很多明顯的四邊形，只看明顯程度會把外框擠掉
function shortlist(sampler, quads, w, h) {
    const near = Math.max(w, h) * 0.012;
    const rated = quads.map(quad => {
        const s = quadSupport(sampler, quad, 14, MIN_STEP);
        return { quad, rough: (s.min + s.mean) * shapeScore(quad, w, h), min: s.min, area: polygonArea(quad) };
    }).filter(c => c.min >= 0.4 && !hasGridLine(sampler, c.quad)); // 格紋桌巾的格線又多又明顯，會把真正的紙邊擠掉
    const picked = [];
    const take = (list, count) => {
        for (const c of list) {
            if (count <= 0) break;
            const seen = picked.some(o => o.every((p, i) => Math.hypot(p.x - c.quad[i].x, p.y - c.quad[i].y) < near));
            if (!seen) { picked.push(c.quad); count--; }
        }
    };
    take([...rated].sort((a, b) => b.rough - a.rough), 6);
    take([...rated].sort((a, b) => b.area - a.area), 6);
    return picked;
}

// ---------- 主流程 ----------

// 精修候選框並評分；四邊沒有足夠落差的回傳 null
function evaluate(sampler, candidate, method, range, w, h) {
    const first = refineQuad(sampler, candidate, range);
    const quad = first && (refineQuad(sampler, first, 3) || first);
    if (!quad) return null;
    const shape = shapeScore(quad, w, h);
    if (!shape || touchesFrame(quad, w, h)) return null;
    const support = quadSupport(sampler, quad, 40, MIN_STEP);
    if (support.min < 0.6 || hasGridLine(sampler, quad)) return null;
    const score = (support.min + support.mean) / 2 * (0.6 + 0.4 * shape) * framingScore(quad, w, h);
    return { quad, method, score };
}

// ---------- 有一兩邊沒拍到的文件 ----------

// 把照片外緣當作沒拍到的那一側（最多相鄰或相對的兩側），和其他直線組成四邊形。
// 相鄰的紙邊要一路延伸到照片外緣才算：文件完整時，紙邊到角落就結束了
function findCutOffDocuments(sampler, lines, range, w, h) {
    const frames = frameLines(w, h);
    const groups = [[], []];
    lines.forEach(line => groups[Math.abs(line.dx) > Math.abs(line.dy) ? 0 : 1].push(line));
    const pairs = [0, 1].map((g) => {
        const all = [...groups[g].slice(0, MAX_LINES_PER_GROUP), ...frames.slice(g * 2, g * 2 + 2)];
        return all.flatMap((a, i) => all.slice(i + 1).map(b => [a, b]));
    });

    const evaluateCutOff = ([a, b], [c, d]) => {
        const frameCount = [a, b, c, d].filter(line => line.isFrame).length;
        if (frameCount < 1 || frameCount > 2) return null;
        let sides = [a, c, b, d]; // 依序相鄰
        const cornersOf = list => list.map((line, i) => intersect(line, list[(i + 1) % 4])); // 第 i 個角在邊 i 和 i + 1 之間
        let corners = cornersOf(sides);
        if (corners.some(p => !p) || !shapeScore(orderClockwise(corners), w, h)) return null;
        // 先用少量取樣排除大部分的組合
        const supportOf = (samples, from, to) => sides.map((line, i) => (line.isFrame ? 1
            : sideSupport(sampler, corners[(i + 3) % 4], corners[i], samples, MIN_STEP, from, to)));
        if (Math.min(...supportOf(14)) < 0.6) return null;

        for (const reach of [range, 3]) {
            sides = sides.map((line, i) => (line.isFrame ? line : refineSide(sampler, corners[(i + 3) % 4], corners[i], reach)));
            corners = cornersOf(sides);
            if (corners.some(p => !p)) return null;
        }
        // 線停在紙邊的影子中間時，兩側一樣深，看不出落差；前後移幾個像素找最清楚的位置
        let support = supportOf(40);
        if (Math.min(...support) < 0.9) {
            sides = sides.map((line, i) => {
                if (line.isFrame || support[i] >= 0.9) return line;
                const from = corners[(i + 3) % 4], to = corners[i];
                const supportAt = (d) => {
                    const move = p => ({ x: p.x - line.dy * d, y: p.y + line.dx * d });
                    return sideSupport(sampler, move(from), move(to), 40, MIN_STEP);
                };
                const d = [0, -1, 1, -2, 2, -3, 3, -4, 4].reduce((best, value) => (supportAt(value) > supportAt(best) ? value : best));
                return { ...line, x: line.x - line.dy * d, y: line.y + line.dx * d };
            });
            corners = cornersOf(sides);
            support = supportOf(40);
        }
        if (Math.min(...support) < 0.75) return null;
        const quad = orderClockwise(corners);
        const shape = shapeScore(quad, w, h);
        if (!shape) return null;
        // 靠近照片外緣的那一段也要看得到紙邊，而且和整條邊是同一側比較亮
        const reaches = sides.every((line, i) => {
            if (line.isFrame) return true;
            const from = corners[(i + 3) % 4], to = corners[i];
            const { direction } = describeSide(sampler, from, to);
            const reachesAt = (start, end) => sideSupport(sampler, from, to, 12, MIN_STEP, start, end) >= 0.75
                && describeSide(sampler, from, to, start, end).direction * Math.sign(direction) >= 0.7;
            return Math.abs(direction) >= 0.7
                && (!sides[(i + 3) % 4].isFrame || reachesAt(0.01, 0.12))
                && (!sides[(i + 1) % 4].isFrame || reachesAt(0.88, 0.99));
        });
        if (!reaches) return null;
        // 另外的邊也貼著照片外緣：是照片本身的邊框
        if (sides.some((line, i) => !line.isFrame && hugsFrame(corners[(i + 3) % 4], corners[i], w, h))) return null;
        const real = support.filter((_, i) => !sides[i].isFrame);
        const mean = real.reduce((sum, value) => sum + value, 0) / real.length;
        const score = (Math.min(...real) + mean) / 2 * (0.6 + 0.4 * shape) * sizeScore(quad, w, h); // 沒拍完整的本來就不會在正中央
        const edges = sides.map((line, i) => ({ from: corners[(i + 3) % 4], to: corners[i], isFrame: !!line.isFrame }));
        return { quad, method: 'cut-off', score, edges };
    };
    return pairs[0].flatMap(pairA => pairs[1].map(pairB => evaluateCutOff(pairA, pairB))).filter(Boolean);
}

// 已經找到的框，是不是沒拍完整的文件裡面的一部分：至少兩條真正的紙邊相同
function sharesEdges(cutOff, quad, tolerance) {
    const isOnSide = ({ from, to }) => quad.some((p, i) => {
        const q = quad[(i + 1) % 4];
        const len = Math.hypot(to.x - from.x, to.y - from.y) || 1;
        const distance = pt => Math.abs((to.x - from.x) * (pt.y - from.y) - (to.y - from.y) * (pt.x - from.x)) / len;
        return distance(p) < tolerance && distance(q) < tolerance;
    });
    return cutOff.edges.filter(edge => !edge.isFrame && isOnSide(edge)).length >= 2;
}

// 取最可信的，再往外找包住它、而且可信度差不多的（紙邊在表格、文字區塊之外）
function pickOutermost(results, tolerance) {
    results.sort((a, b) => b.score - a.score);
    let best = results[0];
    const minScore = best.score * 0.8;
    for (const r of results) {
        if (r.score >= minScore && encloses(r.quad, best.quad, tolerance)) best = r;
    }
    return best;
}

/**
 * @param {string[]} methods 'contour' | 'line' | 'ransac'，依序執行，前面的結果夠可信就不再往下
 * @param {() => Promise<boolean>} pause 每個階段之間呼叫，讓出主緒；回傳 false 代表取消
 * @returns {Promise<{quad, score, method} | null>} quad 為原圖座標，順時針、從左上開始
 */
export async function detectDocument(cv, image, { targetHeight, methods, pause = async () => true }) {
    const input = createDetectionMatFromImage(cv, image, targetHeight);
    const { ratio } = input;
    const w = input.mat.cols, h = input.mat.rows;
    const mats = [input.mat]; // 結束時統一釋放
    const newMat = () => {
        const mat = new cv.Mat();
        mats.push(mat);
        return mat;
    };
    try {
        const rgb = newMat(), smooth = newMat();
        cv.cvtColor(input.mat, rgb, cv.COLOR_RGBA2RGB);
        cv.GaussianBlur(rgb, smooth, new cv.Size(5, 5), 0);
        const sampler = createSampler({ data: copyPixels(smooth), w, h });

        // close 會抹掉亮底上的深色內容，open 相反（深色證件上的淺色字）
        const size = Math.max(9, Math.round(Math.min(w, h) * 0.035)) | 1;
        const kernel = cv.Mat.ones(size, size, cv.CV_8U);
        mats.push(kernel);
        const closed = newMat(), opened = newMat();
        cv.morphologyEx(smooth, closed, cv.MORPH_CLOSE, kernel);
        cv.morphologyEx(smooth, opened, cv.MORPH_OPEN, kernel);
        const layers = [[closed, 30, 80], [closed, 12, 35], [opened, 30, 80], [smooth, 60, 160], [smooth, 10, 30]].map(([flat, low, high]) => {
            const edges = newMat();
            cv.Canny(flat, edges, low, high);
            return { flat, edges };
        });
        if (!await pause()) return null;

        const range = Math.max(4, Math.round(Math.min(w, h) * 0.015));
        const results = [];
        let best = null;
        for (const method of methods) {
            for (const { flat, edges } of layers) {
                let quads;
                if (method === 'contour') {
                    quads = quadsFromContours(cv, edges, w, h);
                } else if (method === 'line') {
                    quads = quadsFromLines(houghLines(cv, edges, w, h), w, h);
                } else {
                    const gray = newMat();
                    cv.cvtColor(flat, gray, cv.COLOR_RGB2GRAY);
                    quads = quadsFromLines(ransacLines(edges, gray, w, h), w, h);
                }
                for (const quad of shortlist(sampler, quads, w, h)) {
                    const result = evaluate(sampler, quad, method, range, w, h);
                    if (result) results.push(result);
                }
                if (!await pause()) return null;
            }
            if (results.length) best = pickOutermost(results, range);
            if (best && best.score >= CONFIDENT_SCORE) break;
        }
        if (best && best.score < MIN_SCORE) best = null;

        // 有一兩邊沒拍到：沒有完整的框，或找到的框只是其中一部分時採用
        const lines = mergeSegments(layers.slice(0, 2).flatMap(({ edges }) => houghSegments(cv, edges, w, h)), w, h);
        const cutOff = findCutOffDocuments(sampler, lines, range, w, h).filter(r => r.score >= MIN_SCORE
            && (best ? encloses(r.quad, best.quad, range, 1.01) && sharesEdges(r, best.quad, range) : polygonArea(r.quad) >= w * h * 0.1));
        if (cutOff.length) best = pickOutermost(cutOff, range);
        if (!best) return null;
        return {
            quad: orderClockwise(best.quad).map(p => ({
                x: Math.max(0, Math.min(image.width, p.x * ratio)),
                y: Math.max(0, Math.min(image.height, p.y * ratio))
            })),
            score: best.score,
            method: best.method
        };
    } finally {
        disposeCvResources(...mats);
    }
}

/**
 * 手動放開角點後的吸附：在 maxMove（原圖像素）範圍內，找這個角兩側的紙邊並求交點。
 * 兩側都要有明確的落差才算數，否則回傳 null
 */
export function snapCorner(cv, image, points, index, { targetHeight, maxMove }) {
    const input = createDetectionMatFromImage(cv, image, targetHeight);
    const rgb = new cv.Mat(), smooth = new cv.Mat();
    try {
        const { ratio } = input;
        cv.cvtColor(input.mat, rgb, cv.COLOR_RGBA2RGB);
        cv.GaussianBlur(rgb, smooth, new cv.Size(5, 5), 0);
        const sampler = createSampler({ data: copyPixels(smooth), w: input.mat.cols, h: input.mat.rows });

        const at = i => ({ x: points[i].x / ratio, y: points[i].y / ratio });
        const corner = at(index), before = at((index + 3) % 4), after = at((index + 1) % 4);
        const range = Math.max(4, Math.round(maxMove / ratio));
        const sideA = refineSide(sampler, before, corner, range);
        const sideB = refineSide(sampler, corner, after, range);
        let snapped = intersect(sideA, sideB);
        if (!snapped) return null;
        // 大範圍找到直線後，再小範圍精修一次
        const along = (line, from, to) => {
            const len = Math.hypot(to.x - from.x, to.y - from.y);
            return { near: snapped, far: { x: snapped.x + line.dx * len, y: snapped.y + line.dy * len } };
        };
        const a = along({ dx: -sideA.dx, dy: -sideA.dy }, before, corner), b = along(sideB, corner, after);
        if (sideSupport(sampler, a.near, a.far, 40, MIN_STEP) < 0.6
            || sideSupport(sampler, b.near, b.far, 40, MIN_STEP) < 0.6) return null;
        snapped = intersect(refineSide(sampler, a.near, a.far, 3), refineSide(sampler, b.near, b.far, 3)) || snapped;
        if (Math.hypot(snapped.x - corner.x, snapped.y - corner.y) > range * 1.4) return null;
        return { x: snapped.x * ratio, y: snapped.y * ratio };
    } finally {
        disposeCvResources(input.mat, rgb, smooth);
    }
}
