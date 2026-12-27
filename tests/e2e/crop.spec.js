import { test, expect } from '@playwright/test';
import { CARD, createPhoto, crop, loadCv, loadPhoto, openApp, readRegion, resultSrc, scan, watchPage } from './helpers.js';
import { SCENES, drawScene } from './scenes.js';

test.beforeEach(({ page }) => openApp(page));

const rectangle = (ratio, longSide = 1000) => {
    const w = longSide, h = Math.round(longSide / ratio);
    return { width: 1600, height: 1400, quad: [[300, 200], [300 + w, 200], [300 + w, 200 + h], [300, 200 + h]] };
};

for (const [label, ratio] of [['證件', 1.586], ['名片', 90 / 54], ['A4', 1.414]]) {
    test(`裁切：自動判斷${label}比例`, async ({ page }) => {
        const { errors } = watchPage(page);
        await scan(page, rectangle(ratio));
        const { width, height } = await readRegion(page, await resultSrc(page), [0, 0, 1, 1]);
        expect(Math.abs(width / height / ratio - 1)).toBeLessThan(0.01);
        await expect(page.locator('#aspectRatio option:checked')).toContainText(label);
        expect(errors).toEqual([]);
    });
}

test('裁切：手動選擇比例優先於自動判斷', async ({ page }) => {
    await loadPhoto(page, await createPhoto(page, CARD));
    await page.click('#openAdvancedBtn');
    await page.selectOption('#aspectRatio', '1.414');
    await page.click('#closeAdvancedBtn');
    await expect(page.locator('#ratioHint')).toContainText('A4');
    await crop(page);
    const { width, height } = await readRegion(page, await resultSrc(page), [0, 0, 1, 1]);
    expect(Math.abs(width / height / 1.414 - 1)).toBeLessThan(0.01);
});

test('裁切：圓角證件的四角塗白，邊緣不留桌面細線', async ({ page }) => {
    await loadCv(page); // drawScene 要用
    const photo = await page.evaluate(({ scene, source }) => {
        const { canvas } = new Function(`return ${source}`)()(scene);
        return canvas.toDataURL('image/jpeg', 0.95).split(',')[1];
    }, { scene: SCENES.find(scene => scene.name === '圓角證件、深色桌面'), source: drawScene.toString() });
    await loadPhoto(page, Buffer.from(photo, 'base64'));
    await crop(page);
    const src = await resultSrc(page);
    for (const corner of [[0, 0, 0.005, 0.005], [0.995, 0, 1, 0.005], [0.995, 0.995, 1, 1], [0, 0.995, 0.005, 1]]) {
        expect((await readRegion(page, src, corner)).min).toBeGreaterThan(240);
    }
    // 桌面亮度 70、紙張 225
    for (const edge of [[0.2, 0.997, 0.8, 1], [0, 0.3, 0.002, 0.8], [0.998, 0.3, 1, 0.8]]) {
        expect((await readRegion(page, src, edge)).min).toBeGreaterThan(150);
    }
});
