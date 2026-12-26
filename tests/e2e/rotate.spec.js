import { test, expect } from '@playwright/test';
import { answerDialog, applyMarkup, crop, dragOnMarkup, openApp, readRegion, resultSrc, scan, toExport, watchPage } from './helpers.js';

test.beforeEach(async ({ page }) => {
    await openApp(page);
    await scan(page);
});

async function rotate(page) {
    const before = await resultSrc(page);
    await page.click('#rotateResultBtn');
    await expect.poll(async () => await resultSrc(page) !== before).toBe(true);
}
const size = async page => {
    const { width, height } = await readRegion(page, await resultSrc(page), [0, 0, 1, 1]);
    return [width, height];
};

test('旋轉結果：順時針 90 度，轉一圈後和原本完全相同', async ({ page }) => {
    const original = await resultSrc(page);
    const [w, h] = await size(page);
    // 文字在左上角，轉一次後在右上角
    expect((await readRegion(page, original, [0.05, 0.1, 0.5, 0.3])).min).toBeLessThan(100);
    await rotate(page);
    expect(await size(page)).toEqual([h, w]);
    await expect(page.locator('#resultResolution')).toContainText(`${h} x ${w}`);
    const rotated = await resultSrc(page);
    expect((await readRegion(page, rotated, [0.7, 0.05, 0.9, 0.5])).min).toBeLessThan(100);
    expect((await readRegion(page, rotated, [0.1, 0.05, 0.5, 0.95])).min).toBeGreaterThan(200);
    for (let i = 0; i < 3; i++) await rotate(page);
    expect(await resultSrc(page) === original).toBe(true);
});

test('旋轉結果：遮蓋的位置跟著轉，之後仍可修改', async ({ page }) => {
    watchPage(page);
    await page.click('#redactBtn');
    await dragOnMarkup(page, [0.1, 0.6], [0.4, 0.9]);
    await applyMarkup(page);
    await rotate(page);
    // 左下角 → 左上角
    expect((await readRegion(page, await resultSrc(page), [0.13, 0.13, 0.37, 0.37])).max).toBeLessThanOrEqual(8);
    expect((await readRegion(page, await resultSrc(page), [0.6, 0.6, 0.65, 0.9])).min).toBeGreaterThan(200);
    await expect(page.locator('#resultMarkupInfo')).toContainText('已遮蓋 1 處');

    await page.click('#redactBtn');
    await page.click('#markupClear');
    await applyMarkup(page);
    expect((await readRegion(page, await resultSrc(page), [0.13, 0.13, 0.37, 0.37])).min).toBeGreaterThan(200);
});

test('旋轉結果：重新裁切後保留方向，換照片後重新開始', async ({ page }) => {
    watchPage(page);
    const [w, h] = await size(page);
    await rotate(page);
    await page.click('#reeditBtn');
    await crop(page);
    await expect.poll(() => size(page)).toEqual([h, w]);
    await toExport(page);
    await page.click('#btnNextScan');
    await answerDialog(page, '還沒儲存、分享或加入多頁', '放棄這張');
    await scan(page);
    expect(await size(page)).toEqual([w, h]);
});
