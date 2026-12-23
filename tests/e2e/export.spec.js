import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { DATE, download, openApp, scan, watchPage } from './helpers.js';

const countPages = async file => (await readFile(await file.path(), 'latin1')).match(/\/Type \/Page\b(?!s)/g)?.length;

test.beforeEach(({ page }) => openApp(page));

test('檔名：預設名稱與自訂名稱', async ({ page }) => {
    await scan(page);
    expect((await download(page, () => page.click('#downloadJpgBtn'))).suggestedFilename()).toBe(`掃描_${DATE}.jpg`);
    await page.fill('#resultFileName', '身分證');
    expect((await download(page, () => page.click('#downloadPdfBtn'))).suggestedFilename()).toBe(`身分證_${DATE}.pdf`);
});

test('檔名：掃描反面時沿用，換一份文件時清空', async ({ page }) => {
    watchPage(page);
    await scan(page);
    await page.fill('#resultFileName', '駕照');
    await page.click('#btnNextScan');
    await scan(page);
    await expect(page.locator('#resultFileName')).toHaveValue('');
    await page.fill('#resultFileName', '身分證');
    await page.click('#addToPdfBtn');
    await scan(page);
    await expect(page.locator('#resultFileName')).toHaveValue('身分證');
});

test('多頁與證件拼版：頁數正確', async ({ page }) => {
    const { dialogs } = watchPage(page);
    for (let i = 0; i < 2; i++) {
        await scan(page);
        await page.click('#addToPdfBtn');
    }
    await expect(page.locator('#pdfPageCount')).toHaveText('2');
    await page.click('#pdfBadgeToggle');

    const pages = await download(page, () => page.click('#btnPreviewExportPdf'));
    expect(pages.suggestedFilename()).toBe(`掃描文件_${DATE}.pdf`);
    expect(await countPages(pages)).toBe(2);

    const sheet = await download(page, () => page.click('#btnPreviewCardSheet'));
    expect(sheet.suggestedFilename()).toBe(`證件影本_${DATE}.pdf`);
    expect(await countPages(sheet)).toBe(1); // 正反面在同一張
    expect(dialogs).toEqual([]);
});
