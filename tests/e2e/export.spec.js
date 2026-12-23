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

test.describe('匯出後再掃新的一份', () => {
    const pickPhoto = async (page) => {
        await page.click('#btnGallery');
        await expect(page.locator('#choiceDialog')).toBeVisible();
    };
    const choose = (page, name) => page.locator('#choiceDialog').getByRole('button', { name }).click();

    test.beforeEach(async ({ page }) => {
        await scan(page);
        await page.fill('#resultFileName', '身分證');
        await page.click('#addToPdfBtn');
        await page.click('#pdfBadgeToggle');
        await download(page, () => page.click('#btnPreviewExportPdf'));
        await expect(page.locator('#btnPreviewExportPdf')).toBeEnabled();
        await page.click('#btnClosePreview');
    });

    test('開始新的一份：不會沿用頁面和檔名', async ({ page }) => {
        await pickPhoto(page);
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), choose(page, '開始新的一份')]);
        expect(chooser).toBeTruthy(); // 選完直接打開相簿，不用再按一次
        await expect(page.locator('#pdfPageCount')).toHaveText('0');
        await scan(page);
        expect((await download(page, () => page.click('#downloadJpgBtn'))).suggestedFilename()).toBe(`掃描_${DATE}.jpg`);
    });

    test('接在上一份後面：保留頁面和檔名，而且只問一次', async ({ page }) => {
        await pickPhoto(page);
        await Promise.all([page.waitForEvent('filechooser'), choose(page, '接在上一份後面')]);
        await scan(page);
        await expect(page.locator('#resultFileName')).toHaveValue('身分證');
        await page.click('#addToPdfBtn');
        await expect(page.locator('#uploadCard')).toBeVisible();
        await expect(page.locator('#pdfPageCount')).toHaveText('2');
    });

    test('取消：什麼都不變', async ({ page }) => {
        await pickPhoto(page);
        await page.keyboard.press('Escape');
        await expect(page.locator('#choiceDialog')).toBeHidden();
        await expect(page.locator('#pdfPageCount')).toHaveText('1');
        await pickPhoto(page); // 之後還是會再問
        await choose(page, '取消');
        await expect(page.locator('#pdfPageCount')).toHaveText('1');
    });

    test('在結果頁加入時也會問，並保留匯出後才取的檔名', async ({ page }) => {
        await scan(page); // 直接選檔，沒有經過首頁的按鈕
        await page.fill('#resultFileName', '健保卡');
        await page.click('#addToPdfBtn');
        await choose(page, '開始新的一份');
        await expect(page.locator('#uploadCard')).toBeVisible();
        await expect(page.locator('#pdfPageCount')).toHaveText('1');
        await expect(page.locator('#pagesFileName')).toHaveValue('健保卡');
    });
});

test('多頁預覽：可以清空全部頁面', async ({ page }) => {
    const { dialogs } = watchPage(page);
    await scan(page);
    await page.fill('#resultFileName', '身分證');
    await page.click('#addToPdfBtn');
    await page.click('#pdfBadgeToggle');
    await page.click('#btnPreviewClear');
    expect(dialogs.join()).toContain('清空');
    await expect(page.locator('#pdfPreviewModal')).toBeHidden();
    await expect(page.locator('#pdfCart')).toBeHidden();
    await expect(page.locator('#pagesFileName')).toHaveValue('');
});
