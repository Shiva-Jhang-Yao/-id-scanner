import { test, expect } from '@playwright/test';
import { applyMarkup, dragOnMarkup, openApp, readRegion, resultSrc, scan, tapOnMarkup } from './helpers.js';

// 用已知位置的文字檢查：每一段都要被單獨找到，而且完整蓋住
function findInDrawing(page, { rotated = false, dark = false, table = false, specks = 0 }) {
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

test('找文字：空白頁不會出錯', async ({ page }) => {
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
