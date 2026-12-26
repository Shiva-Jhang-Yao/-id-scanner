import { test, expect } from '@playwright/test';
import { answerDialog, addPage, applyMarkup, CARD, crop, download, dragOnMarkup, openApp, readRegion, resultSrc, saveAs, scan, toExport, watchPage } from './helpers.js';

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

    // 重新裁切後保留
    await changeResult(page, () => useFilter(page, 'shadow'));
    await page.click('#reeditBtn');
    await crop(page);
    await expect(activeFilter(page)).toHaveText('去陰影');
    expect(errors).toEqual([]);
});

test('更多調整：和一鍵濾鏡共用同一份設定，拉完滑桿馬上套用，重置後回到原色', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await scan(page, { ...CARD, ...COLOR_CARD });
    const original = await resultSrc(page);
    await changeResult(page, () => useFilter(page, 'grayscale'));
    await page.click('#openFiltersBtn');
    const { max: before } = await readRegion(page, await resultSrc(page), [0.7, 0.4, 0.9, 0.6]);
    await changeResult(page, () => page.locator('#slider_b').fill('60'));
    await expect(page.locator('#val_b')).toHaveText('60');
    expect((await readRegion(page, await resultSrc(page), [0.7, 0.4, 0.9, 0.6])).max).toBeLessThan(before - 40);
    await changeResult(page, () => page.check('#chkShadow'));
    await page.click('#closeFiltersBtn');
    await expect(activeFilter(page)).toHaveText('黑白');
    await expect(page.locator('#openFiltersBtn')).toHaveClass(/is-modified/);

    // 連續拉滑桿：最後的結果和最後的數值一致
    await page.click('#openFiltersBtn');
    await changeResult(page, () => page.click('#resetFiltersBtn'));
    expect(await resultSrc(page) === original).toBe(true);
    for (const value of [80, 60, 140, 100]) {
        await page.locator('#slider_b').fill(String(value));
        await page.waitForTimeout(100);
    }
    await expect(page.locator('#resultCard')).not.toHaveClass(/is-busy/);
    await expect.poll(async () => await resultSrc(page) === original).toBe(true);
    await page.click('#closeFiltersBtn');
    await expect(activeFilter(page)).toHaveText('原色');
    await expect(page.locator('#openFiltersBtn')).not.toHaveClass(/is-modified/);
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

test('一鍵濾鏡：處理到一半按返回，不會又跳回調整畫面', async ({ page }) => {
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
    await toExport(page);
    await expect(page.locator('#exportFormat [aria-pressed="true"]')).toHaveText('JPG');
    await download(page, () => saveAs(page, 'pdf'));
    await page.reload();
    await expect(page.locator('#exportFormat [aria-pressed="true"]')).toHaveText('PDF');
    await scan(page);
    await toExport(page);
    expect((await download(page, () => page.click('#saveBtn'))).suggestedFilename()).toMatch(/\.pdf$/);
});

test('匯出畫面：顯示調整後的圖片，返回後可以繼續改', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await scan(page);
    await toExport(page);
    const exported = () => page.locator('#exportImage').getAttribute('src');
    expect(await exported() === await resultSrc(page)).toBe(true);
    await page.click('#backToAdjustBtn');
    await changeResult(page, () => page.click('#rotateResultBtn'));
    await toExport(page);
    expect(await exported() === await resultSrc(page)).toBe(true);
    await page.click('#exportImage');
    await expect(page.locator('#resultViewer')).toBeVisible();
    await page.goBack();
    await expect(page.locator('#exportCard')).toBeVisible();
    await page.goBack();
    await expect(page.locator('#resultCard')).toBeVisible();
    expect(errors).toEqual([]);
});

test('濾鏡：同一份多頁文件自動沿用，換一份就重置', async ({ page }) => {
    watchPage(page);
    await openApp(page);
    await scan(page);
    await changeResult(page, () => useFilter(page, 'grayscale'));
    await addPage(page);
    await scan(page);
    await expect(activeFilter(page)).toHaveText('黑白');
    await page.click('#quickAddBtn');
    await page.click('#pdfBadgeToggle');
    await download(page, () => page.click('#btnPreviewExportPdf'));
    await expect(page.locator('#btnPreviewExportPdf')).toBeEnabled();
    await page.click('#btnClosePreview');
    await scan(page); // 已經匯出，視為新的一份
    await expect(activeFilter(page)).toHaveText('原色');
    await toExport(page);
    await page.click('#btnNextScan');
    await answerDialog(page, '還沒儲存、分享或加入多頁', '放棄這張');
    await scan(page);
    await expect(activeFilter(page)).toHaveText('原色');
});
