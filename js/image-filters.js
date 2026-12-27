// 裁切後的影像處理，由 Web Worker、主緒備援和編輯頁預覽共用，三邊結果才會一致。
// worker 是 classic script，只能用 importScripts 載入，所以這裡不能寫 import / export，改掛在 globalThis。
(() => {
    // 縮小到短邊約 size 像素的 RGB 影像；只需要大致的明暗和顏色時使用
    function shrinkToRgb(cv, rgba, size) {
        const scale = Math.min(1, size / Math.min(rgba.cols, rgba.rows));
        const small = new cv.Mat();
        cv.resize(rgba, small, new cv.Size(Math.max(1, Math.round(rgba.cols * scale)), Math.max(1, Math.round(rgba.rows * scale))), 0, 0, cv.INTER_AREA);
        cv.cvtColor(small, small, cv.COLOR_RGBA2RGB);
        return small;
    }

    // 排在 fraction (0~1) 位置的值；histogram 是 256 格的統計
    function percentile(histogram, fraction) {
        const total = histogram.reduce((sum, count) => sum + count, 0);
        let seen = 0;
        for (let value = 0; value < 256; value++) {
            seen += histogram[value];
            if (seen >= total * fraction) return value;
        }
        return 255;
    }

    // ---------- 白平衡 ----------

    const MAX_WARMTH = Math.log(1.8); // 室內黃光、陰天藍光下，白紙的紅、藍最多差這麼多
    const MAX_TINT = Math.log(1.12);  // 白紙不會偏綠或偏洋紅；偏這麼多就是證件本身的底色

    // 找出畫面裡的白色在照片上是什麼顏色；找不到可信的白色時回傳 null。
    // 白色在每個通道都是最亮的。彩色證件只要有一小塊白底就能當基準，整張都是彩色時不動它
    function findWhite(cv, rgba) {
        const small = shrinkToRgb(cv, rgba, 240);
        try {
            const { data } = small, count = data.length / 3;
            const histograms = [0, 1, 2].map(() => new Uint32Array(256));
            for (let i = 0; i < data.length; i++) histograms[i % 3][data[i]]++;
            const peaks = histograms.map(histogram => Math.max(1, percentile(histogram, 0.99)));
            const sum = [0, 0, 0];
            let found = 0;
            for (let i = 0; i < data.length; i += 3) {
                if (Math.min(data[i] / peaks[0], data[i + 1] / peaks[1], data[i + 2] / peaks[2]) < 0.94) continue;
                for (let ch = 0; ch < 3; ch++) sum[ch] += data[i + ch];
                found++;
            }
            if (found < count * 0.004) return null;
            const white = sum.map(value => value / found);
            const [r, g, b] = white.map(value => Math.log(Math.max(1, value)));
            if (Math.min(...white) < 40 || Math.abs(r - b) > MAX_WARMTH || Math.abs(g - (r + b) / 2) > MAX_TINT) return null;
            return white;
        } finally {
            small.delete();
        }
    }

    // 自動白平衡：以畫面中的白色為基準，把它調回中性的白。直接修改傳入的 RGBA Mat。
    // 不能用整張的平均顏色：彩色底的證件會整張偏色
    function whiteBalance(cv, mat) {
        const white = findWhite(cv, mat);
        if (!white) return;
        const target = (white[0] + white[1] + white[2]) / 3;
        const gains = white.map(value => target / value);
        const tables = gains.map(gain => Uint8ClampedArray.from({ length: 256 }, (_, value) => value * gain));
        const { data } = mat;
        for (let i = 0; i < data.length; i += 4) {
            data[i] = tables[0][data[i]];
            data[i + 1] = tables[1][data[i + 1]];
            data[i + 2] = tables[2][data[i + 2]];
        }
    }

    // ---------- 光線與深色區塊 ----------

    const LIGHT_SIZE = 480;                              // 估計光線用的縮圖短邊
    const DARK_LEVELS = [0.93, 0.85, 0.75, 0.6, 0.45, 0.3]; // 相對於紙張的亮度
    const SOLID_LEVEL = 0.6;                             // 比紙張暗這麼多的區塊，轉成黑白時是黑色

    // 把紙張的光線和印在紙上的深色區塊（標題列、照片、色塊）分開。
    // 影子的邊緣是漸層；印刷的邊緣很清楚。回傳縮圖大小的結果，用完要 delete()：
    // light：沒有深色區塊時，每個位置的紙張顏色（RGB）；solid：每個位置低於多少算黑色，0 = 不是深色區塊
    function analyzeLight(cv, rgba) {
        const mats = [];
        const keep = (mat = new cv.Mat()) => { mats.push(mat); return mat; };
        const light = new cv.Mat();
        try {
            const small = keep(shrinkToRgb(cv, rgba, LIGHT_SIZE));
            const { cols, rows } = small, shortSide = Math.min(cols, rows);
            const kernelSize = Math.max(5, Math.floor(shortSide / 40)) | 1;
            const square = size => keep(cv.Mat.ones(size, size, cv.CV_8U));
            cv.morphologyEx(small, light, cv.MORPH_CLOSE, square(kernelSize)); // 抹掉文字

            const gray = keep(), flat = keep();
            cv.cvtColor(small, gray, cv.COLOR_RGB2GRAY);
            cv.cvtColor(light, flat, cv.COLOR_RGB2GRAY);
            const histogram = new Uint32Array(256);
            for (const value of flat.data) histogram[value]++;
            const paper = Math.max(1, percentile(histogram, 0.95));

            // 邊緣有多清楚：很窄的範圍內就變化完，才是印刷的邊緣
            const spread = (mat, size) => {
                const high = keep(), low = keep(), kernel = square(size);
                cv.dilate(mat, high, kernel);
                cv.erode(mat, low, kernel);
                return { high: high.data.slice(), low: low.data.slice() };
            };
            const near = spread(flat, 5), far = spread(flat, Math.max(9, Math.round(shortSide / 36)) | 1);

            const brightNearby = spread(gray, 7).high;

            const count = cols * rows;
            const dark = new Uint8Array(count), solid = new Uint8Array(count);
            const lightData = light.data.slice(), grayData = gray.data.slice(), flatData = flat.data.slice();
            const mask = keep(new cv.Mat(rows, cols, cv.CV_8U)), labels = keep(), stats = keep(), centers = keep();
            for (const level of DARK_LEVELS) {
                const limit = paper * level, bits = mask.data;
                for (let i = 0; i < count; i++) bits[i] = flatData[i] < limit ? 255 : 0;
                const total = cv.connectedComponentsWithStats(mask, labels, stats, centers, 4, cv.CV_32S);
                const ids = labels.data32S.slice(), info = stats.data32S.slice();
                for (let id = 1; id < total; id++) {
                    const [left, top, width, height, area] = info.subarray(id * 5, id * 5 + 5);
                    if (area < kernelSize * kernelSize) continue;
                    const region = describeRegion({ ids, id, left, top, width, height, cols, rows, near, far, brightNearby, lightData, grayData, flatData });
                    if (!region.isPrinted) continue;
                    const isSolid = region.level < region.around * SOLID_LEVEL && !region.hasDarkInk;
                    const threshold = Math.round((region.level + region.around) / 2);
                    for (let y = top; y < top + height; y++) {
                        for (let i = y * cols + left; i < y * cols + left + width; i++) {
                            if (ids[i] !== id) continue;
                            dark[i] = 255;
                            if (isSolid) solid[i] = threshold;
                        }
                    }
                }
            }
            fillDarkAreas(cv, light, dark, keep, square);
            // 白字附近的底色也算在區塊裡
            if (solid.some(Boolean)) {
                growSolidAreas(solid, grayData, cols, rows, kernelSize * 2);
                const areas = keep(cv.matFromArray(rows, cols, cv.CV_8U, solid));
                cv.morphologyEx(areas, areas, cv.MORPH_CLOSE, square(Math.round(kernelSize * 2.5) | 1));
                solid.set(areas.data);
            }
            blurSmooth(cv, light, shortSide / 40);
            return { light, solid, cols, rows, delete: () => light.delete() };
        } catch (err) {
            light.delete();
            throw err;
        } finally {
            mats.forEach(mat => mat.delete());
        }
    }

    // 一塊比較暗的區域是印在紙上的，還是影子
    function describeRegion({ ids, id, left, top, width, height, cols, rows, near, far, brightNearby, lightData, grayData, flatData }) {
        const inside = new Uint32Array(256), sums = [0, 0, 0], paperSums = [0, 0, 0];
        let area = 0, edges = 0, sharp = 0, touchesBorder = false, around = 0;
        for (let y = top; y < top + height; y++) {
            for (let x = left; x < left + width; x++) {
                const i = y * cols + x;
                if (ids[i] !== id) continue;
                area++;
                inside[flatData[i]]++;
                for (let ch = 0; ch < 3; ch++) sums[ch] += lightData[i * 3 + ch];
                if (x === 0 || y === 0 || x === cols - 1 || y === rows - 1) { touchesBorder = true; continue; }
                if (ids[i - 1] === id && ids[i + 1] === id && ids[i - cols] === id && ids[i + cols] === id) continue;
                edges++;
                around += far.high[i];
                const change = near.high[i] - near.low[i];
                if (change >= far.high[i] * 0.07 && change >= (far.high[i] - far.low[i]) * 0.65) sharp++;
            }
        }
        if (!edges) return { isPrinted: false };
        around /= edges;
        const level = percentile(inside, 0.5);
        if (sharp < edges * 0.6) return { isPrinted: false };
        // 強光下的影子邊緣也很清楚，但它從紙張外面伸進來、不會太暗，顏色也和紙張一樣
        if (touchesBorder && level > around * 0.4) {
            let paperCount = 0;
            for (let i = 0; i < flatData.length; i++) {
                if (flatData[i] < around * 0.95) continue;
                for (let ch = 0; ch < 3; ch++) paperSums[ch] += lightData[i * 3 + ch];
                paperCount++;
            }
            const tone = values => values.map(value => Math.log(Math.max(1, value)) - Math.log(Math.max(1, values[1])));
            const own = tone(sums.map(value => value / area)), other = tone(paperSums.map(value => value / Math.max(1, paperCount)));
            if (Math.max(...own.map((value, ch) => Math.abs(value - other[ch]))) < 0.2) return { isPrinted: false };
        }
        // 裡面有沒有比底色深的字（例如紅底黑字）。銳化會讓白字周圍的底色變深，所以緊鄰亮處的不算
        let darkInk = 0;
        const middle = (level + around) / 2;
        for (let y = top; y < top + height; y++) {
            for (let i = y * cols + left; i < y * cols + left + width; i++) {
                if (ids[i] !== id || brightNearby[i] > middle) continue;
                const base = Math.min(level, flatData[i]);
                if (grayData[i] < base * 0.7 && base - grayData[i] > 15) darkInk++;
            }
        }
        return { isPrinted: true, level, around, hasDarkInk: darkInk > area * 0.01 };
    }

    // 抹掉文字時，白字旁邊的底色會一起被抹掉；從區塊往外，把相連的深色補回來
    function growSolidAreas(solid, grayData, cols, rows, steps) {
        let front = [];
        for (let i = 0; i < solid.length; i++) if (solid[i]) front.push(i);
        for (let step = 0; step < steps && front.length; step++) {
            const next = [];
            for (const i of front) {
                const x = i % cols, y = (i - x) / cols;
                const visit = (j) => {
                    if (solid[j] || grayData[j] >= solid[i]) return;
                    solid[j] = solid[i];
                    next.push(j);
                };
                if (x > 0) visit(i - 1);
                if (x < cols - 1) visit(i + 1);
                if (y > 0) visit(i - cols);
                if (y < rows - 1) visit(i + cols);
            }
            front = next;
        }
    }

    // 深色區塊的位置改用周圍紙張的顏色補上，才不會被當成影子而變亮
    function fillDarkAreas(cv, light, areas, keep, square) {
        const { cols, rows } = light, count = cols * rows;
        if (!areas.includes(255)) return;
        const isDark = keep(cv.matFromArray(rows, cols, cv.CV_8U, areas));
        cv.dilate(isDark, isDark, square(9)); // 邊緣的混色也不要
        const dark = isDark.data.slice();
        if (!dark.includes(0)) return;
        const known = keep(new cv.Mat()), colors = keep(), black = new cv.Scalar(0, 0, 0, 0);
        keep(cv.Mat.ones(rows, cols, cv.CV_8U)).convertTo(known, cv.CV_32F);
        light.convertTo(colors, cv.CV_32F);
        known.setTo(black, isDark);
        colors.setTo(black, isDark);
        const filled = light.data.slice();
        const pending = dark.slice();
        // 先看附近，附近都是深色區塊時再看遠一點
        for (let sigma = 6; pending.includes(255) && sigma < Math.max(cols, rows) * 2; sigma *= 2) {
            blurSmooth(cv, colors, sigma);
            blurSmooth(cv, known, sigma);
            const weights = known.data32F, sums = colors.data32F;
            for (let i = 0; i < count; i++) {
                if (!pending[i] || weights[i] < 0.05) continue;
                for (let ch = 0; ch < 3; ch++) filled[i * 3 + ch] = Math.min(255, sums[i * 3 + ch] / weights[i]);
                pending[i] = 0;
            }
        }
        light.data.set(filled);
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

    // 去除陰影：估計每個位置的紙張有多亮，再把它除掉；本來就是深色的標題列、照片維持深色。
    // 直接修改傳入的 RGBA Mat
    function removeShadow(cv, mat) {
        const analysis = analyzeLight(cv, mat);
        const background = new cv.Mat();
        try {
            cv.resize(analysis.light, background, new cv.Size(mat.cols, mat.rows), 0, 0, cv.INTER_LINEAR);
            const image = mat.data, paper = background.data;
            for (let i = 0, k = 0; i < image.length; i += 4, k += 3) {
                for (let ch = 0; ch < 3; ch++) image[i + ch] = Math.min(255, image[i + ch] * 255 / (paper[k + ch] + 1) + 0.5);
            }
        } finally {
            analysis.delete();
            background.delete();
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

    // 清掉零星的小黑點。緊鄰文字的小點可能是小數點，留著：少了它，1.5 會變成 15
    function removeSpecks(cv, mat, maxArea) {
        const ink = new cv.Mat(), labels = new cv.Mat(), stats = new cv.Mat(), centroids = new cv.Mat();
        const reach = Math.ceil(Math.sqrt(maxArea) * 1.5) + 1;
        const kernel = cv.Mat.ones(reach * 2 + 1, reach * 2 + 1, cv.CV_8U);
        try {
            cv.bitwise_not(mat, ink);
            const count = cv.connectedComponentsWithStats(ink, labels, stats, centroids, 8, cv.CV_32S);
            const areas = Uint32Array.from({ length: count }, (_, i) => (i ? stats.data32S[i * stats.cols + cv.CC_STAT_AREA] : 0));
            const nearText = ink.data, ids = labels.data32S;
            for (let i = 0; i < ids.length; i++) nearText[i] = areas[ids[i]] > maxArea * 3 ? 255 : 0;
            cv.dilate(ink, ink, kernel);
            const isKept = new Uint8Array(count), pixels = mat.data, near = ink.data, id = labels.data32S;
            for (let i = 0; i < id.length; i++) if (near[i] || areas[id[i]] > maxArea) isKept[id[i]] = 1;
            for (let i = 0; i < id.length; i++) if (id[i] && !isKept[id[i]]) pixels[i] = 255;
        } finally {
            [ink, labels, stats, centroids, kernel].forEach(resource => resource.delete());
        }
    }

    const BASE_OFFSET = 8;     // 比周圍暗這麼多才算是字
    const CLEAN_NOISE = 1.5;   // 雜訊比這小就不用處理，保留最銳利的筆畫

    // 轉成純黑白，光線不均也可以。直接修改傳入的灰階 Mat。
    // 每個位置和周圍比較，所以大塊的深色中間會變白；color（同一張影像的 RGBA）用來找出這些區塊，補回黑色。
    // 光線不足的照片有雜訊，直接轉換會讓白底佈滿黑點，所以依雜訊的程度先柔化、提高門檻，最後清掉剩下的小點
    function binarize(cv, gray, color) {
        const analysis = analyzeLight(cv, color);
        analysis.delete();
        const original = analysis.solid.some(Boolean) ? gray.data.slice() : null;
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
        if (original) fillSolidAreas(gray, original, analysis);
    }

    // 深色區塊裡比門檻暗的地方都是黑色，白字維持白色
    function fillSolidAreas({ data, cols, rows }, original, { solid, cols: smallCols, rows: smallRows }) {
        for (let y = 0; y < rows; y++) {
            const row = Math.min(smallRows - 1, Math.floor(y * smallRows / rows)) * smallCols;
            for (let x = 0; x < cols; x++) {
                const threshold = solid[row + Math.min(smallCols - 1, Math.floor(x * smallCols / cols))];
                if (threshold && original[y * cols + x] < threshold) data[y * cols + x] = 0;
            }
        }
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
