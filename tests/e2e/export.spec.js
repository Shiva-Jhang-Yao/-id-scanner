import { test, expect } from '@playwright/test';
import { readFile, stat } from 'node:fs/promises';
import { addPage, answerDialog, DATE, download, openApp, saveAs, scan, toExport, watchPage } from './helpers.js';

const countPages = async file => (await readFile(await file.path(), 'latin1')).match(/\/Type \/Page\b(?!s)/g)?.length;

test.beforeEach(({ page }) => openApp(page));

test('檔名：預設名稱與自訂名稱', async ({ page }) => {
    await scan(page);
    expect((await download(page, () => saveAs(page, 'jpg'))).suggestedFilename()).toBe(`掃描_${DATE}.jpg`);
    await page.fill('#resultFileName', '身分證');
    expect((await download(page, () => saveAs(page, 'pdf'))).suggestedFilename()).toBe(`身分證_${DATE}.pdf`);
});

test('檔名：只是一般的文字欄位，沒有下拉選單', async ({ page }) => {
    for (const id of ['resultFileName', 'pagesFileName', 'cardFileName']) {
        await expect(page.locator(`#${id}`)).not.toHaveAttribute('list');
    }
});

test('檔名：掃描反面時沿用，換一份文件時清空', async ({ page }) => {
    watchPage(page);
    await scan(page);
    await toExport(page);
    await page.fill('#resultFileName', '駕照');
    await page.click('#btnNextScan');
    await answerDialog(page, '還沒儲存、分享或加入多頁', '放棄這張');
    await scan(page);
    await toExport(page);
    await expect(page.locator('#resultFileName')).toHaveValue('');
    await addPage(page, '身分證');
    await scan(page);
    await toExport(page);
    await expect(page.locator('#resultFileName')).toHaveValue('身分證');
});

test('多頁與證件拼版：頁數正確', async ({ page }) => {
    const { dialogs } = watchPage(page);
    for (let i = 0; i < 2; i++) {
        await scan(page);
        await addPage(page);
    }
    await expect(page.locator('#pdfPageCount')).toHaveText('2');
    await page.click('#pdfBadgeToggle');

    const pages = await download(page, () => page.click('#btnPreviewExportPdf'));
    expect(pages.suggestedFilename()).toBe(`掃描文件_${DATE}.pdf`);
    expect(await countPages(pages)).toBe(2);

    const sheet = await download(page, () => page.click('#btnPreviewCardSheet'));
    expect(sheet.suggestedFilename()).toBe(`證件影本_${DATE}.pdf`);
    expect(await countPages(sheet)).toBe(1); // 正反面在同一張

    // 單數頁時先提醒
    await page.click('#btnClosePreview');
    await scan(page);
    await page.click('#toExportBtn');
    await page.click('#addToPdfBtn');
    await page.locator('#choiceDialog').getByRole('button', { name: '接在上一份後面' }).click();
    await page.click('#pdfBadgeToggle');
    await page.click('#btnPreviewCardSheet');
    await answerDialog(page, '共 3 頁，最後一張 A4 會只有一面', '取消');
    await expect(page.locator('#btnPreviewCardSheet')).toHaveText('證件拼版 A4');
    await page.click('#btnPreviewCardSheet');
    expect(await countPages(await download(page, () => answerDialog(page, '共 3 頁', '繼續拼版')))).toBe(2);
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
        await addPage(page, '身分證');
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
        expect((await download(page, () => saveAs(page, 'jpg'))).suggestedFilename()).toBe(`掃描_${DATE}.jpg`);
    });

    test('接在上一份後面：保留頁面和檔名，而且只問一次', async ({ page }) => {
        await pickPhoto(page);
        await Promise.all([page.waitForEvent('filechooser'), choose(page, '接在上一份後面')]);
        await scan(page);
        await expect(page.locator('#resultFileName')).toHaveValue('身分證');
        await page.click('#quickAddBtn'); // 已經選了要接在後面，不用再經過匯出畫面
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

    test('在匯出畫面加入時也會問，並保留匯出後才取的檔名', async ({ page }) => {
        await scan(page); // 直接選檔，沒有經過首頁的按鈕
        await addPage(page, '健保卡');
        await choose(page, '開始新的一份');
        await expect(page.locator('#uploadCard')).toBeVisible();
        await expect(page.locator('#pdfPageCount')).toHaveText('1');
        await expect(page.locator('#pagesFileName')).toHaveValue('健保卡');
    });
});

test('多頁預覽：可以清空全部頁面', async ({ page }) => {
    watchPage(page);
    await scan(page);
    await addPage(page, '身分證');
    await page.click('#pdfBadgeToggle');
    await page.click('#btnPreviewClear');
    await answerDialog(page, '要清空已掃描的 1 頁嗎', '保留');
    await expect(page.locator('#pdfPageCount')).toHaveText('1');
    await page.click('#btnPreviewClear');
    await answerDialog(page, '要清空已掃描的 1 頁嗎', '清空全部');
    await expect(page.locator('#pdfPreviewModal')).toBeHidden();
    await expect(page.locator('#pdfCart')).toBeHidden();
    await expect(page.locator('#pagesFileName')).toHaveValue('');
});

test('檔案大小：匯出畫面直接看到壓縮後的結果，JPG、PDF、多頁都一致，並記住選擇', async ({ page }) => {
    const { errors } = watchPage(page);
    await scan(page, { width: 3000, height: 4000, quad: [[250, 250], [2750, 250], [2750, 3785], [250, 3785]] });
    const original = await page.locator('#resultImage').getAttribute('src');
    await toExport(page);
    const meta = page.locator('#exportMeta');
    const size = async name => (await stat(await (await download(page, name)).path())).size;
    await expect(meta).toContainText(/[KM]B.*像素/);
    const jpg = { high: await size(() => saveAs(page, 'jpg')) };
    await page.click('#exportCard [data-quality="small"]');
    await expect(meta).toContainText('1754 像素');
    jpg.small = await size(() => saveAs(page, 'jpg'));
    expect(jpg.small).toBeLessThan(jpg.high * 0.6);
    expect(await size(() => saveAs(page, 'pdf'))).toBeLessThan(jpg.small + 20_000);
    await page.click('#backToAdjustBtn');
    expect(await page.locator('#resultImage').getAttribute('src') === original).toBe(true); // 掃描結果保留原本的畫質

    await addPage(page);
    await page.click('#pdfBadgeToggle');
    await expect(page.locator('#pagesQuality')).toHaveValue('small');
    const small = await size(() => page.click('#btnPreviewExportPdf'));
    await expect(page.locator('#btnPreviewExportPdf')).toBeEnabled();
    await page.selectOption('#pagesQuality', 'high');
    expect(await size(() => page.click('#btnPreviewExportPdf'))).toBeGreaterThan(small * 1.6);
    await page.selectOption('#pagesQuality', 'normal');
    await page.reload();
    await expect(page.locator('#exportCard [data-quality="normal"]')).toHaveAttribute('aria-pressed', 'true');
    expect(errors).toEqual([]);
});

test('PDF：橫的文件用橫式頁面，直的不變', async ({ page }) => {
    watchPage(page);
    await scan(page, { width: 2000, height: 1500, quad: [[200, 200], [1614, 200], [1614, 1200], [200, 1200]] });
    await addPage(page);
    await scan(page, { width: 1500, height: 2000, quad: [[200, 200], [1200, 200], [1200, 1614], [200, 1614]] });
    await addPage(page);
    await page.click('#pdfBadgeToggle');
    const pdf = await readFile(await (await download(page, () => page.click('#btnPreviewExportPdf'))).path(), 'latin1');
    const sizes = [...pdf.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map(match => [Math.round(match[1]), Math.round(match[2])]);
    expect(sizes).toEqual([[842, 595], [595, 842]]);
});
