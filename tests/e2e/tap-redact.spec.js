import { test, expect } from '@playwright/test';
import { applyMarkup, dragOnMarkup, loadCv, openApp, readRegion, resultSrc, scan, tapOnMarkup } from './helpers.js';

// 用已知位置的文字檢查：每一段都要被單獨找到，而且完整蓋住
async function findInDrawing(page, { rotated = false, dark = false, table = false, specks = 0 }) {
    await loadCv(page);
    return page.evaluate(async ({ rotated, dark, table, specks }) => {
        const [W, H] = [1000, 631];
        const card = Object.assign(document.createElement('canvas'), { width: W, height: H });
        const ctx = card.getContext('2d');
        ctx.fillStyle = dark ? '#1d3557' : '#e9e4d6';
        ctx.fillRect(0, 0, W, H);
        ctx.strokeStyle = dark ? '#ccc' : '#444';
        ctx.lineWidth = 3;
        for (let y = 110; table && y < H; y += 120) ctx.strokeRect(40, y, 900, 120);
        ctx.fillStyle = dark ? '#f1faee' : '#222';
        const texts = [['NAME', 60, 180, 30], ['TEST PERSON', 300, 182, 44], ['NUMBER', 60, 300, 30], ['A123456789', 300, 302, 44], ['0912-345-678', 300, 422, 36]];
        if (specks) texts.push(['TITLE', 60, 90, 80]); // 髒點不能讓大字被當成圖案
        const expected = texts.map(([text, x, y, size]) => {
            ctx.font = `${size}px sans-serif`;
            ctx.fillText(text, x, y);
            const m = ctx.measureText(text);
            return { x: x - m.actualBoundingBoxLeft, y: y - m.actualBoundingBoxAscent, w: m.actualBoundingBoxLeft + m.actualBoundingBoxRight, h: m.actualBoundingBoxAscent + m.actualBoundingBoxDescent, text };
        });
        // 紙上的小髒點；避開文字附近，才能比對範圍
        let seed = 7;
        const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
        const placed = [];
        while (placed.length < specks) {
            const x = random() * W, y = random() * H, size = 2 + random() * 2;
            if (expected.some(b => x > b.x - 60 && x < b.x + b.w + 60 && y > b.y - 15 && y < b.y + b.h + 15)) continue;
            if (placed.some(p => Math.hypot(p.x - x, p.y - y) < 12)) continue; // 疊在一起就不是小點了
            ctx.fillRect(x, y, size, size);
            placed.push({ x, y });
        }
        let canvas = card, boxes = expected;
        if (rotated) {
            canvas = Object.assign(document.createElement('canvas'), { width: H, height: W });
            const turned = canvas.getContext('2d');
            turned.translate(H, 0);
            turned.rotate(Math.PI / 2);
            turned.drawImage(card, 0, 0);
            boxes = expected.map(b => ({ x: H - b.y - b.h, y: b.x, w: b.h, h: b.w, text: b.text }));
        }
        const image = new Image();
        image.src = canvas.toDataURL('image/jpeg', 0.92);
        await image.decode();
        const { findTextRegions } = await import('/js/text-finder.js');
        const regions = findTextRegions(window.cv, image);
        const missing = boxes.filter(b => !regions.some(r => r.x <= b.x + 1 && r.y <= b.y + 1
            && r.x + r.w >= b.x + b.w - 1 && r.y + r.h >= b.y + b.h - 1
            && r.w * r.h < b.w * b.h * 2.5)).map(b => b.text);
        return { missing, count: regions.length, expected: boxes.length };
    }, { rotated, dark, table, specks });
}

test.beforeEach(({ page }) => openApp(page));

for (const [name, options] of [['一般', {}], ['深色底', { dark: true }], ['表格', { table: true }], ['轉了 90 度', { rotated: true }], ['紙上有很多小髒點', { specks: 200 }]]) {
    test(`找文字：${name}`, async ({ page }) => {
        const { missing, count, expected } = await findInDrawing(page, options);
        expect(missing).toEqual([]);
        expect(count).toBe(expected);
    });
}

test('找文字：行距很近的整頁文字，每一行分開', async ({ page }) => {
    await loadCv(page);
    const { count, tallest } = await page.evaluate(async () => {
        const canvas = Object.assign(document.createElement('canvas'), { width: 2000, height: 2828 });
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ddd';
        ctx.fillRect(0, 0, 2000, 2828);
        ctx.fillStyle = '#222';
        ctx.font = '28px sans-serif';
        for (let i = 0; i < 60; i++) ctx.fillText('Lorem ipsum dolor sit amet consectetur adipiscing elit sed do 12345', 60, 60 + i * 44);
        const image = new Image();
        image.src = canvas.toDataURL('image/jpeg', 0.9);
        await image.decode();
        const { findTextRegions } = await import('/js/text-finder.js');
        const regions = findTextRegions(window.cv, image);
        return { count: regions.length, tallest: Math.max(...regions.map(region => region.h)) };
    });
    expect(count).toBe(60);
    expect(tallest).toBeLessThan(44);
});

test('找文字：背景有圖案的票券，只標示文字和 QR code', async ({ page }) => {
    await loadCv(page);
    const { missing, extraArea, codes } = await page.evaluate(async () => {
        const [W, H] = [1400, 840];
        const canvas = Object.assign(document.createElement('canvas'), { width: W, height: H });
        const ctx = canvas.getContext('2d');
        let seed = 11;
        const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

        // 天空漸層、雲、光暈
        const sky = ctx.createLinearGradient(0, 0, 0, H);
        sky.addColorStop(0, '#5f7396');
        sky.addColorStop(0.5, '#ecd3a0');
        sky.addColorStop(1, '#e4e2e4');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, W, H);
        for (let i = 0; i < 60; i++) {
            const x = random() * W, y = random() * 380, r = 20 + random() * 70;
            const cloud = ctx.createRadialGradient(x, y, 0, x, y, r);
            cloud.addColorStop(0, 'rgba(255,240,210,0.6)');
            cloud.addColorStop(1, 'rgba(255,240,210,0)');
            ctx.fillStyle = cloud;
            ctx.fillRect(x - r, y - r, r * 2, r * 2);
        }
        ctx.strokeStyle = 'rgba(255,245,215,0.9)';
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.arc(330, 300, 260, 0, Math.PI * 2);
        ctx.stroke();
        // 城市
        for (let x = 0; x < W; x += 14 + random() * 22) {
            ctx.fillStyle = `rgba(110,95,90,${0.2 + random() * 0.3})`;
            const height = 30 + random() * 90;
            ctx.fillRect(x, 470 - height, 10 + random() * 24, height);
        }
        // 外框
        ctx.strokeStyle = '#b99a5e';
        ctx.lineWidth = 2;
        for (const inset of [0, 8]) {
            ctx.beginPath();
            ctx.roundRect(40 + inset, 500 + inset, 700 - inset * 2, 300 - inset * 2, 24);
            ctx.stroke();
        }

        const texts = [['TEST PARTY 2027', 420, 90, 44, '#4a3420'], ['Please arrive before 17:25', 60, 440, 26, '#33302e'], ['NAME', 80, 570, 30, '#33302e'],
            ['TEST PERSON', 220, 572, 40, '#33302e'], ['99001234', 220, 650, 30, '#33302e'], ['Client Product RD', 220, 730, 30, '#33302e']];
        const expected = texts.map(([text, x, y, size, color]) => {
            ctx.font = `bold ${size}px sans-serif`;
            ctx.fillStyle = color;
            ctx.fillText(text, x, y);
            const m = ctx.measureText(text);
            return { text, x, y: y - m.actualBoundingBoxAscent, w: m.width, h: m.actualBoundingBoxAscent + m.actualBoundingBoxDescent };
        });

        // 外觀像 QR code 的圖案：三個角落方框加上亂數格子
        const cell = 7, code = { text: 'QR', x: 560, y: 560, w: cell * 21, h: cell * 21 };
        ctx.fillStyle = '#eee';
        ctx.fillRect(code.x - 14, code.y - 14, code.w + 28, code.h + 28);
        const fill = (color, x, y, size) => {
            ctx.fillStyle = color;
            ctx.fillRect(code.x + x * cell, code.y + y * cell, size * cell, size * cell);
        };
        for (let y = 0; y < 21; y++) for (let x = 0; x < 21; x++) if (random() < 0.5) fill('#222', x, y, 1);
        for (const [x, y] of [[0, 0], [14, 0], [0, 14]]) {
            fill('#eee', x === 0 ? 0 : x - 1, y === 0 ? 0 : y - 1, 8);
            fill('#222', x, y, 7);
            fill('#eee', x + 1, y + 1, 5);
            fill('#222', x + 2, y + 2, 3);
        }

        const image = new Image();
        image.src = canvas.toDataURL('image/jpeg', 0.92);
        await image.decode();
        const { findTextRegions } = await import('/js/text-finder.js');
        const regions = findTextRegions(window.cv, image);
        const covers = (r, b) => r.x <= b.x + 3 && r.y <= b.y + 3 && r.x + r.w >= b.x + b.w - 3 && r.y + r.h >= b.y + b.h - 3 && r.w * r.h < b.w * b.h * 2.5;
        const targets = [...expected, code];
        const extra = regions.filter(r => !targets.some(b => r.x < b.x + b.w && r.x + r.w > b.x && r.y < b.y + b.h && r.y + r.h > b.y));
        return {
            missing: targets.filter(b => !regions.some(r => covers(r, b))).map(b => b.text),
            extraArea: extra.reduce((total, r) => total + r.w * r.h, 0) / (W * H),
            codes: regions.filter(r => r.x < code.x + code.w - 5 && r.x + r.w > code.x + 5 && r.y < code.y + code.h - 5 && r.y + r.h > code.y + 5).length
        };
    });
    expect(missing).toEqual([]);
    expect(codes).toBe(1); // QR code 整個算一塊，不會只遮到一角
    expect(extraArea).toBeLessThan(0.02);
});

test('找文字：空白頁不會出錯', async ({ page }) => {
    await loadCv(page);
    const count = await page.evaluate(async () => {
        const canvas = Object.assign(document.createElement('canvas'), { width: 800, height: 500 });
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#eee';
        ctx.fillRect(0, 0, 800, 500);
        const image = new Image();
        image.src = canvas.toDataURL();
        await image.decode();
        const { findTextRegions } = await import('/js/text-finder.js');
        return findTextRegions(window.cv, image).length;
    });
    expect(count).toBe(0);
});

// helpers.js 的測試證件：文字從 (0.08, 0.16) 到約 (0.47, 0.24)
const TEXT = [0.2, 0.2], TEXT_AREA = [0.085, 0.16, 0.45, 0.235];

test('點一下文字就遮蓋，點空白處不會', async ({ page }) => {
    await scan(page);
    expect((await readRegion(page, await resultSrc(page), TEXT_AREA)).max).toBeGreaterThan(200);
    await page.click('#redactBtn');
    await tapOnMarkup(page, [0.6, 0.7]);
    await expect(page.locator('#markupClear')).toBeDisabled();
    await tapOnMarkup(page, TEXT);
    await expect(page.locator('#markupDelete')).toBeEnabled(); // 已選取，可以直接微調
    await applyMarkup(page);
    await expect(page.locator('#resultMarkupInfo')).toContainText('已遮蓋 1 處');
    const src = await resultSrc(page);
    expect((await readRegion(page, src, TEXT_AREA)).max).toBeLessThanOrEqual(8);
    expect((await readRegion(page, src, [0.1, 0.4, 0.9, 0.9])).min).toBeGreaterThan(200); // 其他地方沒動到
});

test('點一下遮蓋後可以復原，也可以拖動黑框', async ({ page }) => {
    await scan(page);
    await page.click('#redactBtn');
    await tapOnMarkup(page, TEXT);
    await page.click('#markupUndo');
    await expect(page.locator('#markupClear')).toBeDisabled();
    await tapOnMarkup(page, TEXT);
    await dragOnMarkup(page, TEXT, [TEXT[0], TEXT[1] + 0.4]);
    await applyMarkup(page);
    const src = await resultSrc(page);
    await expect(page.locator('#resultMarkupInfo')).toContainText('已遮蓋 1 處');
    expect((await readRegion(page, src, TEXT_AREA)).max).toBeGreaterThan(200);
    expect((await readRegion(page, src, [0.1, 0.57, 0.4, 0.62])).max).toBeLessThanOrEqual(8);
});

test('找文字的過程中，圖片不會在手指底下移動', async ({ page }) => {
    await scan(page);
    const positions = await page.evaluate(async () => {
        const stage = document.getElementById('markupStage');
        const seen = new Set();
        document.getElementById('redactBtn').click();
        const until = performance.now() + 5000;
        let framesAfter = 0;
        while (performance.now() < until && framesAfter < 5) {
            await new Promise(requestAnimationFrame);
            const { top, height } = stage.getBoundingClientRect();
            if (height) seen.add(`${top},${height}`);
            if (stage.dataset.textRegions) framesAfter++;
        }
        return { seen: [...seen], done: framesAfter === 5 };
    });
    expect(positions.done).toBe(true);
    expect(positions.seen).toHaveLength(1);
});
