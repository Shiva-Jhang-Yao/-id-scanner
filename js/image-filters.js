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

    // 把圓角外側塗成白色，邊緣做一個像素的漸層避免鋸齒。直接修改傳入的 RGBA Mat
    function fillRoundedCorners(mat, radii) {
        const { data, cols, rows } = mat;
        radii.forEach((radius, index) => {
            if (!radius) return;
            const right = index === 1 || index === 2;
            const bottom = index >= 2;
            const edge = radius - Math.max(1.5, radius * 0.03); // 往內多蓋一點，遮住交界的混色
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

    globalThis.imageFilters = { whiteBalance, removeShadow, findRoundedCorners, fillRoundedCorners };
})();
