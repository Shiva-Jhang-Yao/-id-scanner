import { test, expect } from '@playwright/test';
import { applyMarkup, CARD, crop, download, dragOnMarkup, openApp, readRegion, resultSrc, saveAs, scan, watchPage } from './helpers.js';

const useFilter = (page, name) => page.click(`[data-filter="${name}"]`);
async function changeResult(page, action) {
    const before = await resultSrc(page);
    await action();
    await expect.poll(async () => await resultSrc(page) !== before, { timeout: 15_000 }).toBe(true);
    await expect(page.locator('#resultCard')).not.toHaveClass(/is-busy/);
}
const activeFilter = page => page.locator('#filterPresets [aria-pressed="true"]');

// 彩色紙張：看得出有沒有變成黑白
const COLOR_CARD = { paper: '#d9b48a' };

// 圖片中最大的色差；灰階和黑白都接近 0
const colorfulness = async page => page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 40;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0, 40, 40);
    const { data } = ctx.getImageData(0, 0, 40, 40);
    let max = 0;
    for (let i = 0; i < data.length; i += 4) max = Math.max(max, data[i] - data[i + 2]);
    return max;
}, await resultSrc(page));

test('一鍵濾鏡：切換後立即套用，可以換回原色', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await scan(page, { ...CARD, ...COLOR_CARD });
    const original = await resultSrc(page);
    await expect(activeFilter(page)).toHaveText('原色');
    expect(await colorfulness(page)).toBeGreaterThan(40);

    await changeResult(page, () => useFilter(page, 'grayscale'));
    await expect(activeFilter(page)).toHaveText('黑白');
    expect(await colorfulness(page)).toBeLessThan(8);
    await changeResult(page, () => useFilter(page, 'binarize'));
    await expect(activeFilter(page)).toHaveText('文件');
    expect((await readRegion(page, await resultSrc(page), [0.7, 0.4, 0.9, 0.6])).min).toBeGreaterThan(240); // 底色變白
    await changeResult(page, () => useFilter(page, 'none'));
    expect(await resultSrc(page) === original).toBe(true);

    // 和編輯頁的濾鏡面板一致
    await changeResult(page, () => useFilter(page, 'shadow'));
    await page.click('#reeditBtn');
    await page.click('#openFiltersBtn');
    await expect(page.locator('#chkShadow')).toBeChecked();
    await expect(page.locator('#chkGrayscale')).not.toBeChecked();
    await page.check('#chkGrayscale');
    await page.click('#closeFiltersBtn');
    await crop(page);
    await expect(activeFilter(page)).toHaveCount(0); // 兩個一起用，不屬於任何一個
    expect(errors).toEqual([]);
});

test('一鍵濾鏡：旋轉、遮蓋都保留，之後仍可修改', async ({ page }) => {
    watchPage(page);
    await openApp(page);
    await scan(page);
    await changeResult(page, () => page.click('#rotateResultBtn'));
    await page.click('#redactBtn');
    await dragOnMarkup(page, [0.1, 0.6], [0.4, 0.9]);
    await applyMarkup(page);
    const { width, height } = await readRegion(page, await resultSrc(page), [0, 0, 1, 1]);

    await changeResult(page, () => useFilter(page, 'grayscale'));
    const covered = await readRegion(page, await resultSrc(page), [0.13, 0.63, 0.37, 0.87]);
    expect([covered.width, covered.height]).toEqual([width, height]);
    expect(covered.max).toBeLessThanOrEqual(8);
    await expect(page.locator('#resultMarkupInfo')).toContainText('已遮蓋 1 處');

    await page.click('#redactBtn');
    await page.click('#markupClear');
    await applyMarkup(page);
    expect((await readRegion(page, await resultSrc(page), [0.13, 0.63, 0.37, 0.87])).max).toBeGreaterThan(200);
});

test('一鍵濾鏡：處理到一半按返回，不會又跳回結果頁', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await scan(page);
    await page.evaluate(() => { // 同一瞬間按下，處理一定還沒完成
        document.querySelector('[data-filter="grayscale"]').click();
        window.wasBusy = document.getElementById('resultCard').inert;
        window.history.back();
    });
    expect(await page.evaluate(() => window.wasBusy)).toBe(true);
    await expect(page.locator('#editorCard')).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(page.locator('#resultCard')).toBeHidden();
    await crop(page);
    await expect(activeFilter(page)).toHaveText('黑白');
    await changeResult(page, () => useFilter(page, 'none')); // 沒有卡在處理中
    expect(errors).toEqual([]);
});

test('儲存：記住上次選的格式', async ({ page }) => {
    watchPage(page);
    await openApp(page);
    await scan(page);
    await expect(page.locator('#exportFormat [aria-pressed="true"]')).toHaveText('JPG');
    await download(page, () => saveAs(page, 'pdf'));
    await page.reload();
    await expect(page.locator('#exportFormat [aria-pressed="true"]')).toHaveText('PDF');
    await scan(page);
    expect((await download(page, () => page.click('#saveBtn'))).suggestedFilename()).toMatch(/\.pdf$/);
});

for (const [width, height] of [[320, 568], [390, 664], [740, 340], [1280, 720]]) {
    test(`版面：${width} × ${height} 的結果頁不用捲動就能儲存，而且不會蓋住內容`, async ({ page }) => {
        await page.addInitScript(() => { navigator.canShare = () => true; });
        await page.setViewportSize({ width, height });
        await openApp(page);
        await scan(page);
        for (const id of ['#exportFormat', '#shareBtn', '#saveBtn']) await expect(page.locator(id)).toBeInViewport({ ratio: 1 });
        expect(await page.evaluate(() => [...document.querySelectorAll('#resultCard button')].filter(el => el.offsetParent).filter((el) => {
            const { width, height, left, right } = el.getBoundingClientRect();
            return width < 44 || height < 44 || left < 0 || right > innerWidth || el.scrollWidth > el.clientWidth + 1;
        }).map(el => el.id || el.textContent))).toEqual([]);
        expect((await page.locator('#shareBtn').boundingBox()).height).toBeLessThan(52); // 文字沒有斷成兩行
        // 捲到最下面時，最後一排按鈕在固定列的上方
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        const next = await page.locator('#btnNextScan').boundingBox(), bar = await page.locator('.export-bar').boundingBox();
        expect(next.y + next.height).toBeLessThanOrEqual(bar.y);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
}
