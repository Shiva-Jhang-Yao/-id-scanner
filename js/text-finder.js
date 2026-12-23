// 找出圖片裡一行一行的文字在哪裡（只找位置，不辨識內容），讓使用者點一下就能遮蓋。
//
// 作法：
// 1. 找出「細筆畫」：比周圍深或比周圍淺的細線條。色塊、照片、漸層比筆畫粗，這一步就會消失。
// 2. 每個筆畫連成的小塊當成字的零件，大小、深淺相近又靠得近的合併成一行。
// 3. 字和外圍的底色不同；字與字之間的空隙和底色相同，不算。
// 4. 挑出像文字的行：筆畫夠密、排得夠滿、高度整齊、深淺和其他文字差不多。
// 橫書、直書（或轉了 90 度的證件）都適用。

const MAX_SIDE = 1400;         // 分析用的解析度；再大只會變慢
const MIN_CONTRAST = 24;       // 筆畫和周圍至少要有的明暗差，濾掉紙張紋理與防偽底紋
const MAX_STROKE = 0.026;      // 筆畫最粗佔短邊的比例
const MAX_LETTER_SIZE = 0.16;  // 比短邊的 16% 還高的不是文字
const MAX_LETTER_GAP = 0.8;    // 字距超過字高的 80% 就分成兩段，例如「姓名　王小明」

const right = box => box.x + box.w;
const bottom = box => box.y + box.h;
const area = box => box.w * box.h;
const overlapX = (a, b) => Math.min(right(a), right(b)) - Math.max(a.x, b.x);
const overlapY = (a, b) => Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y);
const overlapArea = (a, b) => Math.max(0, overlapX(a, b)) * Math.max(0, overlapY(a, b));
const swapAxes = ({ x, y, w, h, ...rest }) => ({ ...rest, x: y, y: x, w: h, h: w });
const sum = (items, value) => items.reduce((total, item) => total + value(item), 0);

function union(a, b) {
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
    return { x, y, w: Math.max(right(a), right(b)) - x, h: Math.max(bottom(a), bottom(b)) - y };
}

function weightedMedian(items, value, weight) {
    const sorted = [...items].sort((a, b) => value(a) - value(b));
    let remaining = sum(sorted, weight) / 2;
    const middle = sorted.find(item => (remaining -= weight(item)) <= 0);
    return middle ? value(middle) : 0;
}

// 把 mask 裡橫向或直向連續至少 length 像素的部分畫到 lines。
// 等同兩次 MORPH_OPEN，但長的 kernel 很慢，直接數連續長度快很多
function markLongRuns(mask, lines, length) {
    const { rows, cols, data: source } = mask, target = lines.data;
    target.fill(0);
    const runs = new Int32Array(cols); // 每一欄目前往上連續多長
    for (let y = 0; y <= rows; y++) {
        const start = y * cols;
        let run = 0;
        for (let x = 0; x < cols; x++) {
            if (y < rows && source[start + x]) {
                run++;
                runs[x]++;
                continue;
            }
            if (run >= length) target.fill(255, start + x - run, start + x);
            run = 0;
            if (runs[x] >= length) {
                for (let k = 1; k <= runs[x]; k++) target[start + x - k * cols] = 255;
            }
            runs[x] = 0;
        }
        if (run >= length) target.fill(255, start + cols - run, start + cols);
    }
}

// 回傳 { groups: [深色筆畫, 淺色筆畫], gray }；筆畫是 [{ x, y, w, h, ink, contrast, tone }]，tone 為平均亮度
function findLetters(cv, image, scale) {
    const mats = [];
    const keep = (mat) => {
        mats.push(mat);
        return mat;
    };
    const newMat = () => keep(new cv.Mat());
    const newKernel = (w, h) => keep(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(w, h)));
    try {
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        const gray = newMat();
        cv.cvtColor(keep(cv.imread(canvas)), gray, cv.COLOR_RGBA2GRAY);
        cv.GaussianBlur(gray, gray, new cv.Size(3, 3), 0);

        const shortSide = Math.min(canvas.width, canvas.height);
        const strokeSize = Math.max(9, Math.round(shortSide * MAX_STROKE)) | 1;
        const reach = Math.max(15, Math.round(shortSide * 0.03)) | 1;
        const maxSize = Math.round(shortSide * MAX_LETTER_SIZE);
        const strokeKernel = newKernel(strokeSize, strokeSize), reachKernel = newKernel(reach, reach);
        const smallKernel = newKernel(3, 3);
        const minimum = keep(new cv.Mat(gray.rows, gray.cols, cv.CV_8U, new cv.Scalar(MIN_CONTRAST)));
        const strokes = newMat(), limit = newMat(), mask = newMat();
        const lines = keep(new cv.Mat(gray.rows, gray.cols, cv.CV_8U));
        const labels = newMat(), stats = newMat(), centroids = newMat();

        const groups = [cv.MORPH_BLACKHAT, cv.MORPH_TOPHAT].map((polarity) => {
            cv.morphologyEx(gray, strokes, polarity, strokeKernel);

            // 門檻跟著附近最明顯的筆畫走：深色字旁邊的淡底紋不算，整片淡色的字仍找得到
            cv.dilate(strokes, limit, reachKernel);
            limit.convertTo(limit, cv.CV_8U, 0.4);
            cv.max(limit, minimum, limit);
            cv.compare(strokes, limit, mask, cv.CMP_GT);

            // 去掉表格線與外框，否則整張表格會連成一塊
            markLongRuns(mask, lines, maxSize);
            cv.dilate(lines, lines, smallKernel);
            cv.subtract(mask, lines, mask);

            const count = cv.connectedComponentsWithStats(mask, labels, stats, centroids, 8, cv.CV_32S);
            const letters = new Array(count);
            for (let i = 1; i < count; i++) {
                const [x, y, w, h, ink] = stats.data32S.subarray(i * 5, i * 5 + 5);
                if (Math.max(w, h) < 4 || ink < 6) continue;
                // 粗體字會黏成長長一條，所以只有長寬都太大的才不是文字
                if (Math.min(w, h) > maxSize) continue;
                // 又大又空的是外框、花邊或圖案的輪廓；文字的筆畫會佔掉不少面積
                if (Math.max(w, h) > shortSide * 0.03 && ink < w * h * 0.2) continue;
                letters[i] = { x, y, w, h, ink, contrast: 0, tone: 0 };
            }
            const label = labels.data32S, value = strokes.data, tone = gray.data;
            for (let i = 0; i < label.length; i++) {
                const letter = label[i] && letters[label[i]];
                if (!letter) continue;
                letter.contrast += value[i];
                letter.tone += tone[i];
            }
            return letters.filter(Boolean).map(letter => ({ ...letter, contrast: letter.contrast / letter.ink, tone: letter.tone / letter.ink }));
        });
        return { groups, gray: { data: gray.data.slice(), width: gray.cols, height: gray.rows } };
    } finally {
        mats.forEach(mat => mat.delete());
    }
}

// 把同一行的字合併。先當成橫書處理；直書時由呼叫端把 x、y 對調
function groupIntoLines(letters) {
    const typical = weightedMedian(letters, letter => letter.h, letter => letter.ink);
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
    for (let i = 0; i < sorted.length; i++) {
        const a = sorted[i];
        for (let j = i + 1; j < sorted.length; j++) {
            const b = sorted[j];
            const gap = b.x - right(a);
            if (gap > maxGap) break;
            if (overlapY(a, b) < Math.min(a.h, b.h) * 0.6) continue;
            // 大小差很多時，小的只能是緊鄰的標點或部首
            const small = Math.min(a.size, b.size), large = Math.max(a.size, b.size);
            if (gap > large * (small * 2.5 < large ? 0.4 : MAX_LETTER_GAP)) continue;
            // 同一行字的深淺相近；和背景圖案差很多
            if (Math.max(a.contrast, b.contrast) > Math.min(a.contrast, b.contrast) * 2.5) continue;
            nearest[a.index] = Math.min(nearest[a.index], Math.max(0, gap));

            const from = root(j), to = root(i);
            if (from === to) continue;
            // 合併後明顯變高，代表其實是上下兩行被色塊或圖案連在一起
            const top = Math.min(extents[from].top, extents[to].top), end = Math.max(extents[from].bottom, extents[to].bottom);
            const tallest = Math.max(...[from, to].map(key => extents[key].bottom - extents[key].top), typical);
            if (end - top > tallest * 1.4) continue;
            parent[from] = to;
            extents[to] = { top, bottom: end };
        }
    }
    const lines = new Map();
    sorted.forEach((letter, i) => {
        const key = root(i);
        if (!lines.has(key)) lines.set(key, []);
        lines.get(key).push(letter);
    });
    return { lines: [...lines.values()].flatMap(splitMessyLine), nearest };
}

// 高矮不齊或很稀疏的，多半是幾行字被背景圖案串在一起：拿掉過大的零件，剩下的重新分行
function splitMessyLine(letters) {
    const line = describeLine(letters);
    if (line.letters < 6 || (line.even > 0.7 && line.density > 0.2)) return [line];
    const height = weightedMedian(letters, letter => letter.h, letter => Math.min(letter.w, letter.h));
    const rest = letters.filter(letter => letter.h <= height * 1.8);
    return rest.length < letters.length ? groupIntoLines(rest).lines : [line];
}

function describeLine(letters) {
    const box = letters.reduce(union);
    const ink = sum(letters, letter => letter.ink);
    const covered = new Uint8Array(box.w);
    letters.forEach(letter => covered.fill(1, letter.x - box.x, right(letter) - box.x));
    return {
        x: box.x, y: box.y, w: box.w, h: box.h,
        letters: letters.length,
        largest: Math.max(...letters.map(letter => Math.max(letter.w, letter.h))),
        chars: box.w / box.h,                                         // 大約幾個字寬
        contrast: sum(letters, letter => letter.contrast * letter.ink) / ink,
        tone: sum(letters, letter => letter.tone * letter.ink) / ink,
        density: ink / area(box),                                     // 筆畫佔的面積
        cover: covered.reduce((total, value) => total + value, 0) / box.w, // 橫向排得多滿
        even: sum(letters, letter => (letter.h > box.h * 0.45 ? letter.ink : 0)) / ink // 高度整齊的程度
    };
}

// 緊鄰方框外圍一圈的亮度（中位數）
function toneAround({ x, y, w, h }, { data, width, height }) {
    const margin = 3, tones = [];
    const left = Math.max(0, x - margin), top = Math.max(0, y - margin);
    const end = Math.min(width - 1, x + w + margin), floor = Math.min(height - 1, y + h + margin);
    for (let i = left; i <= end; i++) tones.push(data[top * width + i], data[floor * width + i]);
    for (let j = top; j <= floor; j++) tones.push(data[j * width + left], data[j * width + end]);
    return tones.sort((a, b) => a - b)[tones.length >> 1];
}

// 挑出像文字的行
function selectTextLines(lines) {
    const candidates = lines.filter(line => line.h >= 7 && line.cover > 0.5 && line.density > 0.18);
    // 用最有把握的行推算這張圖的字有多高、多深；依字數加權，髒點和圖案才不會影響結果
    const sure = candidates.filter(line => line.letters > 2 && line.chars > 2 && line.even > 0.6);
    const reference = sure.length ? sure : candidates;
    const height = weightedMedian(reference, line => line.h, line => line.chars);
    const contrast = weightedMedian(reference, line => line.contrast, line => line.chars);
    return candidates.filter((line) => {
        if (line.largest < height * 0.4 || line.h > height * 6) return false; // 整行都是小點，或大得像圖案
        if (line.letters < 6 && line.density < 0.36 && line.contrast < contrast * 0.95) return false; // 零散又偏淡的線條
        if (line.letters === 1 && line.chars > 3 && line.density > 0.85) return false; // 實心的橫條
        if (line.letters === 1 && line.chars < 1.5) { // 單獨一個字，條件要嚴格一點
            return line.contrast >= contrast * 0.7 && line.h >= height * 0.6 && line.h <= height * 2.5 && line.chars >= 0.45;
        }
        if (line.contrast >= contrast * 0.55) return true;
        return line.contrast >= contrast * 0.25 && line.letters > 5 && line.chars > 4 && line.even > 0.7; // 淡色的字
    });
}

const scoreOf = line => line.contrast * Math.min(0.5, line.density) * line.even * Math.min(12, line.letters + line.chars);

// 深色字之間的空隙看起來像淺色字，反過來也是。同一個地方只留最像文字的那一個
function removeDuplicates(lines) {
    const scored = lines.map(line => ({ ...line, score: scoreOf(line) }));
    // 一塊裡面包著好幾行更像文字的，是行與行之間的空隙
    const single = scored.filter((line) => {
        const inside = scored.filter(other => other.h * 1.5 < line.h && other.letters > 2
            && overlapArea(line, other) > area(other) * 0.7 && other.score > line.score * 0.5);
        return sum(inside, area) < area(line) * 0.2;
    });
    const kept = [];
    for (const line of single.sort((a, b) => b.score - a.score)) {
        const rival = kept.find(other => overlapArea(other, line) > Math.min(area(other), area(line)) * (other.polarity === line.polarity ? 0.5 : 0.1));
        if (!rival) {
            kept.push(line);
        } else if (overlapY(rival, line) > Math.max(rival.h, line.h) * 0.6) {
            Object.assign(rival, union(rival, line)); // 同一行，各找到一部分
        }
    }
    return kept;
}

// QR code 三個角各有一個同樣大小的方框，用它們的位置推出整個範圍。只遮住一部分沒有意義，所以整個算一塊
function findQrCodes(letters, gray) {
    const similar = (a, b) => Math.abs(a - b) < Math.max(a, b) * 0.15;
    // 從中心往四個方向，應該依序是黑、白、黑
    const isFinder = ({ x, y, w, h }) => [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dy]) => {
        const tone = offset => gray.data[Math.round(y + h * (0.5 + dy * offset)) * gray.width + Math.round(x + w * (0.5 + dx * offset))];
        return tone(2 / 7) - Math.max(tone(0), tone(1 / 14), tone(3 / 7)) > MIN_CONTRAST;
    });
    const squares = letters.filter(letter => letter.w >= 12 && similar(letter.w, letter.h) && isFinder(letter));
    const codes = [];
    for (const corner of squares) {
        const beside = squares.filter(other => other !== corner && similar(other.w, corner.w) && Math.abs(other.y - corner.y) < corner.h * 0.2);
        const below = squares.filter(other => other !== corner && similar(other.w, corner.w) && Math.abs(other.x - corner.x) < corner.w * 0.2);
        for (const a of beside) {
            for (const b of below) {
                const width = Math.abs(a.x - corner.x), height = Math.abs(b.y - corner.y);
                // QR code 寬 21～177 格，角落的方框是 7 格
                if (!similar(width, height) || width < corner.w * 1.8 || width > corner.w * 24) continue;
                const box = [a, b].reduce(union, corner);
                if (!codes.some(code => overlapArea(code, box) > area(box) * 0.5)) codes.push(box);
            }
        }
    }
    return codes;
}

// 回傳 [{ x, y, w, h }]，單位是原圖像素，已經往外留一點邊
export function findTextRegions(cv, image) {
    const { naturalWidth, naturalHeight } = image;
    const scale = Math.min(1, MAX_SIDE / Math.max(naturalWidth, naturalHeight));
    const { groups, gray } = findLetters(cv, image, scale);
    const horizontal = groups.map(groupIntoLines);
    const vertical = groups.map(letters => groupIntoLines(letters.map(swapAxes)));

    // 字和字的距離比行距近，所以看多數的字離左右比較近，還是離上下比較近
    const votes = groups.flatMap((letters, i) => letters.map((_, k) => Math.sign(horizontal[i].nearest[k] - vertical[i].nearest[k]) || 0));
    const isVertical = sum(votes, vote => vote) > sum(votes, Math.abs) * 0.1;

    const lines = (isVertical ? vertical : horizontal).flatMap((group, polarity) => group.lines.map(line => ({ ...line, polarity })))
        .filter((line) => {
            const difference = toneAround(isVertical ? swapAxes(line) : line, gray) - line.tone;
            return (line.polarity === 0 ? difference : -difference) > line.contrast * 0.4;
        });
    const codes = findQrCodes(groups[0], gray);
    const text = removeDuplicates(selectTextLines(lines))
        .map(line => (isVertical ? swapAxes(line) : line))
        .filter(line => !codes.some(code => overlapArea(code, line) > area(line) * 0.5));
    return [...codes, ...text].map((box) => {
        const padding = Math.max(2, Math.min(box.w, box.h) * (codes.includes(box) ? 0.03 : 0.15));
        const x = Math.max(0, (box.x - padding) / scale), y = Math.max(0, (box.y - padding) / scale);
        return {
            x, y,
            w: Math.min(naturalWidth, (right(box) + padding) / scale) - x,
            h: Math.min(naturalHeight, (bottom(box) + padding) / scale) - y
        };
    });
}
