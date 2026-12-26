// 裁切後的影像處理，由 Web Worker、主緒備援和編輯頁預覽共用，三邊結果才會一致。
// worker 是 classic script，只能用 importScripts 載入，所以這裡不能寫 import / export，改掛在 globalThis。
(() => {
    // 自動白平衡 (gray-world)：讓 RGB 三個通道的平均值相等。直接修改傳入的 RGBA Mat
    function whiteBalance(cv, mat) {
        const rgb = new cv.Mat();
        const channels = new cv.MatVector();
        try {
            cv.cvtColor(mat, rgb, cv.COLOR_RGBA2RGB, 0);
            cv.split(rgb, channels);
            // MatVector.get() 每次都回傳新的 Mat，用完要自己 delete，否則整塊影像會漏掉
            const singles = [0, 1, 2].map(ch => channels.get(ch));
            const means = singles.map(single => cv.mean(single)[0]);
            const target = (means[0] + means[1] + means[2]) / 3;
            singles.forEach((single, ch) => {
                single.convertTo(single, -1, target / Math.max(1, means[ch]), 0);
                channels.set(ch, single);
                single.delete();
            });
            cv.merge(channels, rgb);
            cv.cvtColor(rgb, mat, cv.COLOR_RGB2RGBA, 0);
        } finally {
            rgb.delete();
            channels.delete();
        }
    }

    // 大範圍的高斯模糊：結果本來就很平滑，縮小後再模糊、放大回來幾乎沒有差別，但快很多
    function blurSmooth(cv, mat, sigma) {
        const factor = Math.max(1, Math.floor(sigma / 4));
        const full = new cv.Size(mat.cols, mat.rows);
        const small = new cv.Size(Math.max(1, Math.round(mat.cols / factor)), Math.max(1, Math.round(mat.rows / factor)));
        cv.resize(mat, mat, small, 0, 0, cv.INTER_AREA);
        cv.GaussianBlur(mat, mat, new cv.Size(0, 0), sigma / factor, sigma / factor);
        cv.resize(mat, mat, full, 0, 0, cv.INTER_LINEAR);
    }

    // 去除陰影：用 morphology close 估計背景光場，再把它除掉。直接修改傳入的 RGBA Mat
    function removeShadow(cv, mat) {
        const shortSide = Math.min(mat.cols, mat.rows);
        const kSize = Math.max(15, Math.floor(shortSide / 40)) | 1; // 必須為奇數
        const rgb = new cv.Mat();
        const channels = new cv.MatVector();
        const normalized = new cv.MatVector();
        const kernel = cv.Mat.ones(kSize, kSize, cv.CV_8U);
        try {
            cv.cvtColor(mat, rgb, cv.COLOR_RGBA2RGB, 0);
            cv.split(rgb, channels);
            for (let ch = 0; ch < 3; ch++) {
                const channel = channels.get(ch);
                const background = new cv.Mat();
                try {
                    cv.morphologyEx(channel, background, cv.MORPH_CLOSE, kernel);
                    blurSmooth(cv, background, shortSide / 40);
                    channel.convertTo(channel, cv.CV_32F);
                    background.convertTo(background, cv.CV_32F, 1, 1); // +1 避免除以 0
                    cv.divide(channel, background, channel, 255, -1);
                    channel.convertTo(channel, cv.CV_8U);
                    normalized.push_back(channel);
                } finally {
                    channel.delete();
                    background.delete();
                }
            }
            cv.merge(normalized, rgb);
            cv.cvtColor(rgb, mat, cv.COLOR_RGB2RGBA, 0);
        } finally {
            [rgb, channels, normalized, kernel].forEach(resource => resource.delete());
        }
    }

    // ---------- 文件（純黑白） ----------

    // 紙張空白處的雜訊（標準差）：把影像分成小塊，取比較平坦的那幾塊，字和圖案才不會算進去
    function estimatePaperNoise({ data, cols, rows }) {
        const size = 16, grid = 40, deviations = [];
        if (cols < size || rows < size) return 0;
        for (let gy = 0; gy < grid; gy++) {
            for (let gx = 0; gx < grid; gx++) {
                const x0 = Math.floor((cols - size) * gx / (grid - 1)), y0 = Math.floor((rows - size) * gy / (grid - 1));
                let sum = 0, squares = 0;
                for (let y = y0; y < y0 + size; y++) {
                    for (let x = x0; x < x0 + size; x++) {
                        const value = data[y * cols + x];
                        sum += value;
                        squares += value * value;
                    }
                }
                const count = size * size;
                deviations.push(Math.sqrt(Math.max(0, squares / count - (sum / count) ** 2)));
            }
        }
        return deviations.sort((a, b) => a - b)[Math.floor(deviations.length * 0.25)];
    }

    // 清掉零星的小黑點；標點和筆畫比較大，不受影響
    function removeSpecks(cv, mat, maxArea) {
        const ink = new cv.Mat(), labels = new cv.Mat(), stats = new cv.Mat(), centroids = new cv.Mat();
        try {
            cv.bitwise_not(mat, ink);
            const count = cv.connectedComponentsWithStats(ink, labels, stats, centroids, 8, cv.CV_32S);
            const isSpeck = new Uint8Array(count);
            for (let i = 1; i < count; i++) isSpeck[i] = stats.data32S[i * stats.cols + cv.CC_STAT_AREA] <= maxArea ? 1 : 0;
            const pixels = mat.data, ids = labels.data32S;
            for (let i = 0; i < ids.length; i++) if (isSpeck[ids[i]]) pixels[i] = 255;
        } finally {
            [ink, labels, stats, centroids].forEach(resource => resource.delete());
        }
    }

    const BASE_OFFSET = 8;     // 比周圍暗這麼多才算是字
    const CLEAN_NOISE = 1.5;   // 雜訊比這小就不用處理，保留最銳利的筆畫

    // 轉成純黑白，光線不均也可以。直接修改傳入的灰階 Mat。
    // 光線不足的照片有雜訊，直接轉換會讓白底佈滿黑點，所以依雜訊的程度先柔化、提高門檻，最後清掉剩下的小點
    function binarize(cv, gray) {
        const shortSide = Math.min(gray.cols, gray.rows);
        const block = Math.min(51, Math.max(15, Math.floor(shortSide / 30)) | 1); // 必須為奇數
        let offset = BASE_OFFSET;
        const noise = estimatePaperNoise(gray), isNoisy = noise > CLEAN_NOISE;
        if (isNoisy) {
            const sigma = Math.min(1, Math.max(0.6, noise / 8)); // 柔化太多，筆畫會變粗、小字會黏在一起
            cv.GaussianBlur(gray, gray, new cv.Size(0, 0), sigma, sigma);
            offset = Math.min(24, Math.max(BASE_OFFSET + 2, estimatePaperNoise(gray) * 3.5));
        }
        cv.adaptiveThreshold(gray, gray, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, block, offset);
        if (isNoisy) removeSpecks(cv, gray, Math.max(2, Math.round((shortSide / 700) ** 2)));
    }

    // 黑白文件存成 PNG：比 JPG 小很多，而且筆畫邊緣不會有雜點。
    // rgba：每個像素 4 個位元組。bits：1 = 純黑白，4 = 16 階灰色（加了浮水印）。
    // 瀏覽器不支援壓縮時回傳 null，由呼叫端改存 JPG
    async function encodeGrayPng(rgba, width, height, bits = 1) {
        if (typeof CompressionStream === 'undefined') return null;
        const levels = 2 ** bits - 1, perByte = 8 / bits;
        const stride = Math.ceil(width / perByte) + 1; // 每一列前面多 1 個位元組，表示不使用濾波
        const raw = new Uint8Array(stride * height);
        for (let y = 0, pixel = 0; y < height; y++) {
            const start = y * stride + 1;
            for (let x = 0; x < width; x++, pixel += 4) {
                raw[start + Math.floor(x / perByte)] |= Math.round(rgba[pixel] / 255 * levels) << (8 - bits - x % perByte * bits);
            }
        }
        const packed = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
        const header = new DataView(new ArrayBuffer(13));
        header.setUint32(0, width);
        header.setUint32(4, height);
        header.setUint8(8, bits); // 其餘為 0：灰階、不交錯
        return new Blob([
            new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
            pngChunk('IHDR', new Uint8Array(header.buffer)), pngChunk('IDAT', packed), pngChunk('IEND', new Uint8Array(0))
        ], { type: 'image/png' });
    }

    function pngChunk(type, data) {
        const chunk = new Uint8Array(data.length + 12), view = new DataView(chunk.buffer);
        view.setUint32(0, data.length);
        for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i);
        chunk.set(data, 8);
        let crc = 0xFFFFFFFF;
        for (let i = 4; i < data.length + 8; i++) {
            crc ^= chunk[i];
            for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
        }
        view.setUint32(data.length + 8, ~crc >>> 0);
        return chunk;
    }

    // ---------- 圓角補白 ----------

    const ARC_ANGLES = [22, 33, 45, 57, 68].map(deg => deg * Math.PI / 180);
    const MIN_CORNER_STEP = 18;     // 桌面與卡片至少要差這麼多，才算露出桌面
    const MAX_DESK_DIFFERENCE = 12; // 角落與裁切框外的桌面最多差這麼多
    const MIN_SIBLING_STEP = 8;     // 其他角已確定是圓角時，可以放寬

    // 以 (cx, cy) 為中心的小區塊平均色；超出影像時回傳 null
    function patchColor({ data, cols, rows }, cx, cy, radius) {
        const x0 = Math.round(cx) - radius, y0 = Math.round(cy) - radius;
        const size = radius * 2 + 1;
        if (x0 < 0 || y0 < 0 || x0 + size > cols || y0 + size > rows) return null;
        const sum = [0, 0, 0];
        for (let y = y0; y < y0 + size; y++) {
            for (let x = x0; x < x0 + size; x++) {
                const i = (y * cols + x) * 4;
                sum[0] += data[i]; sum[1] += data[i + 1]; sum[2] += data[i + 2];
            }
        }
        return sum.map(v => v / (size * size));
    }

    function colorDistance(a, b) {
        return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / Math.sqrt(3);
    }

    // 找出四角露出桌面的圓角半徑（左上、右上、右下、左下），沒有圓角的角為 0。
    // corners 是裁切框四角在原圖 source 的位置，用來比對角落的顏色是不是外面的桌面：
    // 只有確定是桌面才補白，避免蓋掉證件本身的底色或圖案。
    function findRoundedCorners(warped, source, corners) {
        const image = { data: warped.data, cols: warped.cols, rows: warped.rows };
        const photo = { data: source.data, cols: source.cols, rows: source.rows };
        const shortSide = Math.min(image.cols, image.rows);
        const center = {
            x: corners.reduce((sum, p) => sum + p.x, 0) / 4,
            y: corners.reduce((sum, p) => sum + p.y, 0) / 4
        };

        const samplers = corners.map((corner, index) => {
            const right = index === 1 || index === 2;
            const bottom = index >= 2;
            // (u, v) = 從該角往內的距離
            const at = (u, v, radius) => patchColor(image,
                right ? image.cols - 1 - u : u, bottom ? image.rows - 1 - v : v, radius);

            // 裁切框外側的桌面顏色
            const dx = corner.x - center.x, dy = corner.y - center.y;
            const reach = Math.hypot(dx, dy);
            const outward = Math.max(6, reach * 0.03);
            const desk = patchColor(photo, corner.x + dx / reach * outward, corner.y + dy / reach * outward, 2);
            // 半徑 r 的弧線在某個角度上，外側與內側的顏色
            const across = (r, angle) => {
                const gap = Math.max(1.5, r * 0.08);
                const spot = distance => [r - distance * Math.cos(angle), r - distance * Math.sin(angle)];
                const [ou, ov] = spot(r + gap).map(v => Math.max(1, v));
                const [iu, iv] = spot(r - gap);
                return { outside: at(ou, ov, 1), inside: at(iu, iv, 1) };
            };
            return { desk, tip: at(2, 2, 1), across };
        });

        const radii = samplers.map(({ desk, tip, across }) => {
            if (!desk || !tip) return 0;
            let best = { radius: 0, step: MIN_CORNER_STEP };
            for (let r = shortSide * 0.025; r <= shortSide * 0.15; r += Math.max(1, shortSide * 0.0025)) {
                let weakest = Infinity;
                for (const angle of ARC_ANGLES) {
                    const { outside, inside } = across(r, angle);
                    if (!outside || !inside) { weakest = 0; break; }
                    const step = colorDistance(outside, inside);
                    // 弧線外側要跟角尖、桌面同色，內側則是另一個顏色
                    const deskLimit = Math.min(MAX_DESK_DIFFERENCE, colorDistance(inside, desk) * 0.6);
                    if (colorDistance(outside, tip) > step * 0.5 || colorDistance(outside, desk) > deskLimit) {
                        weakest = 0;
                        break;
                    }
                    weakest = Math.min(weakest, step);
                }
                if (weakest > best.step) best = { radius: r, step: weakest };
            }
            return best.radius;
        });

        // 同一張證件的四個圓角大小相同。確定有圓角後，被陰影或反光干擾的角改看平均顏色
        const found = radii.filter(Boolean).sort((a, b) => a - b);
        if (!found.length || found[found.length - 1] > found[0] * 1.6) return radii;
        const typical = found[Math.floor(found.length / 2)];
        const average = colors => [0, 1, 2].map(ch => colors.reduce((sum, c) => sum + c[ch], 0) / colors.length);
        return radii.map((radius, index) => {
            const { desk, across } = samplers[index];
            if (radius || !desk) return radius;
            const samples = ARC_ANGLES.map(angle => across(typical, angle));
            if (samples.some(({ outside, inside }) => !outside || !inside)) return 0;
            const outside = average(samples.map(sample => sample.outside));
            const inside = average(samples.map(sample => sample.inside));
            const step = colorDistance(outside, inside);
            return step >= MIN_SIBLING_STEP && colorDistance(outside, desk) < step * 0.8 ? typical : 0;
        });
    }

    // 補白從離圓心多遠開始；往內多蓋一點，遮住交界的混色
    function cornerFillEdge(radius) {
        return radius - Math.max(1.5, radius * 0.03);
    }

    // 把圓角外側塗成白色，邊緣做一個像素的漸層避免鋸齒。直接修改傳入的 RGBA Mat
    function fillRoundedCorners(mat, radii) {
        const { data, cols, rows } = mat;
        radii.forEach((radius, index) => {
            if (!radius) return;
            const right = index === 1 || index === 2;
            const bottom = index >= 2;
            const edge = cornerFillEdge(radius);
            const size = Math.ceil(radius);
            for (let v = 0; v < size; v++) {
                for (let u = 0; u < size; u++) {
                    const cover = Math.min(1, Math.hypot(radius - u - 0.5, radius - v - 0.5) - edge);
                    if (cover <= 0) continue;
                    const x = right ? cols - 1 - u : u, y = bottom ? rows - 1 - v : v;
                    const i = (y * cols + x) * 4;
                    for (let ch = 0; ch < 3; ch++) data[i + ch] += (255 - data[i + ch]) * cover;
                }
            }
        });
    }

    // ---------- 邊緣細線 ----------

    const MIN_LINE_STEP = 10; // 細線與卡片至少要差這麼多

    // color 是否介於紙張與桌面兩色之間；邊界上的像素常是兩者的混色
    function isBlendOf(color, paper, desk) {
        const span = desk.map((v, i) => v - paper[i]);
        const lengthSq = span.reduce((sum, v) => sum + v * v, 0);
        if (!lengthSq) return false;
        const t = color.reduce((sum, v, i) => sum + (v - paper[i]) * span[i], 0) / lengthSq;
        if (t < 0.15 || t > 1.5) return false; // 陰影會比桌面再深一些
        const mixed = paper.map((v, i) => v + span[i] * t);
        return colorDistance(color, mixed) < Math.max(6, colorDistance(color, paper) * 0.35);
    }

    // 圓角補白的弧線與實際紙邊差一點點時，內側會留下一道桌面色的弧線；用再往內的紙張顏色補上
    function removeCornerLines(image, radii, bandWidth) {
        const { data, cols, rows } = image;
        radii.forEach((radius, index) => {
            if (!radius) return;
            const right = index === 1 || index === 2;
            const bottom = index >= 2;
            const at = (u, v, size) => patchColor(image, right ? cols - 1 - u : u, bottom ? rows - 1 - v : v, size);
            const desk = at(2, 2, 1);
            if (!desk) return;
            const edge = cornerFillEdge(radius);
            const paperDistance = edge - bandWidth - 2;
            for (let v = 0; v < radius; v++) {
                for (let u = 0; u < radius; u++) {
                    const du = radius - u - 0.5, dv = radius - v - 0.5;
                    const distance = Math.hypot(du, dv);
                    if (distance < edge - bandWidth || distance > edge + 1) continue;
                    const scale = paperDistance / distance;
                    const paper = at(radius - du * scale - 0.5, radius - dv * scale - 0.5, 1);
                    const color = at(u, v, 0);
                    if (!paper || colorDistance(color, paper) < MIN_LINE_STEP || !isBlendOf(color, paper, desk)) continue;
                    const i = ((bottom ? rows - 1 - v : v) * cols + (right ? cols - 1 - u : u)) * 4;
                    for (let ch = 0; ch < 3; ch++) data[i + ch] = paper[ch];
                }
            }
        });
    }

    // 裁切框比紙邊大一點點時，邊緣會露出一條桌面或陰影的細線；用旁邊紙張的顏色補上。
    // 只處理從邊緣開始、很薄、而且顏色像裁切框外側的部分，避免改到證件的內容。
    // transform 是原圖 → 裁切結果的透視矩陣，radii 是 findRoundedCorners 的結果。直接修改傳入的 RGBA Mat
    function removeEdgeLines(cv, warped, source, transform, radii) {
        const inverse = new cv.Mat();
        cv.invert(transform, inverse);
        const m = Array.from(inverse.data64F);
        inverse.delete();

        const image = { data: warped.data, cols: warped.cols, rows: warped.rows };
        const photo = { data: source.data, cols: source.cols, rows: source.rows };
        const { data, cols, rows } = image;
        const shortSide = Math.min(cols, rows);
        const maxDepth = Math.max(4, Math.round(shortSide * 0.008));
        removeCornerLines(image, radii, maxDepth);

        const outsideColor = (x, y) => {
            const w = m[6] * x + m[7] * y + m[8];
            return patchColor(photo, (m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w, 0);
        };

        // [邊長, (沿邊位置, 離邊距離) → 座標]
        const sides = [
            [cols, (i, d) => [i, d]],
            [cols, (i, d) => [i, rows - 1 - d]],
            [rows, (i, d) => [d, i]],
            [rows, (i, d) => [cols - 1 - d, i]]
        ];
        for (const [length, locate] of sides) {
            const color = (i, d) => patchColor(image, ...locate(i, d), 0);

            // 每個位置的細線厚度；0 = 沒有細線
            const depths = new Uint16Array(length);
            for (let i = 0; i < length; i++) {
                const inner = patchColor(image, ...locate(Math.max(1, Math.min(length - 2, i)), maxDepth + 3), 1);
                const border = color(i, 0);
                if (!inner) continue;
                const step = colorDistance(border, inner);
                if (step < MIN_LINE_STEP) continue;
                const looksOutside = [2, 3, 4].some(d => {
                    const outside = outsideColor(...locate(i, -d));
                    return outside && isBlendOf(border, inner, outside);
                });
                if (!looksOutside) continue;
                const limit = Math.max(MIN_LINE_STEP, step * 0.25);
                let depth = 1;
                while (depth <= maxDepth && colorDistance(color(i, depth), inner) > limit) depth++;
                if (depth <= maxDepth) depths[i] = depth;
            }

            // 細線是連續的；附近多數位置都有才處理，單獨幾點可能是內容或雜訊。
            // 厚度至少取附近的平均，漏掉的位置也一起補，邊緣才不會斷斷續續
            const reach = Math.max(4, Math.round(shortSide * 0.015));
            const counts = new Uint32Array(length + 1);
            const sums = new Uint32Array(length + 1);
            for (let i = 0; i < length; i++) {
                counts[i + 1] = counts[i] + (depths[i] ? 1 : 0);
                sums[i + 1] = sums[i] + depths[i];
            }
            for (let i = 0; i < length; i++) {
                const from = Math.max(0, i - reach), to = Math.min(length, i + reach + 1);
                const count = counts[to] - counts[from];
                if (count < (to - from) * (depths[i] ? 0.5 : 0.7)) continue;
                const depth = Math.max(depths[i], Math.round((sums[to] - sums[from]) / count));
                const [sx, sy] = locate(i, depth + 1); // 多跳過一個像素，避開交界的混色
                const start = (sy * cols + sx) * 4;
                for (let d = 0; d <= depth; d++) {
                    const [x, y] = locate(i, d);
                    data.copyWithin((y * cols + x) * 4, start, start + 3);
                }
            }
        }
    }

    globalThis.imageFilters = {
        whiteBalance, removeShadow, binarize, encodeGrayPng, findRoundedCorners, fillRoundedCorners, removeEdgeLines
    };
})();
