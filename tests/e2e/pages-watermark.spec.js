import { test, expect } from '@playwright/test';
import {
    addPage, answerDialog, applyMarkup, CARD, crop, download, dragOnMarkup, expectDraft, findLayoutProblems, openApp,
    readRegion, resultSrc, scan, waitForEngine, watchPage
} from './helpers.js';

const BLANK = [0.4, 0.5, 0.98, 0.98]; // 只有底色的地方；有浮水印時會有深色
const info = page => page.locator('#resultMarkupInfo');
const getPages = page => page.locator('.pdf-page-image').evaluateAll(images => images.map(image => image.src));
const openPreview = page => page.click('#pdfBadgeToggle');

async function isMarked(page, src) {
    return (await readRegion(page, src, BLANK)).min < 215;
}
const areMarked = async page => {
    const results = [];
    for (const src of await getPages(page)) results.push(await isMarked(page, src));
    return results;
};

async function addPages(page, count) {
    for (let i = 1; i <= count; i++) {
        await scan(page, { ...CARD, text: `PAGE ${i}` });
        if (i === 1) await addPage(page);
        else await page.click('#quickAddBtn');
    }
}

// 在多頁預覽一次加到每一頁
async function markAll(page, text) {
    await page.click('#btnPagesWatermark');
    await expect(page.locator('#markupPanel')).toBeVisible();
    await page.fill('#watermarkText', text);
    await page.click('#markupApply');
    await expect(page.locator('#markupPanel')).toBeHidden();
}

test('每一頁浮水印：一次加到全部，遮蓋保留，可以更換和移除', async ({ page }) => {
    const { dialogs, errors } = watchPage(page);
    await openApp(page);
    await scan(page, { ...CARD, text: 'PAGE 1' });
    await page.click('#redactBtn');
    await dragOnMarkup(page, [0.1, 0.6], [0.3, 0.9]);
    await applyMarkup(page);
    await addPage(page);
    await scan(page, { ...CARD, text: 'PAGE 2' });
    await page.click('#rotateResultBtn');
    await expect(page.locator('#resultCard')).not.toHaveClass(/is-busy/);
    await page.click('#quickAddBtn');
    await scan(page, { ...CARD, text: 'PAGE 3' });
    await page.click('#watermarkBtn'); // 這一頁先自己加了別的
    await page.fill('#watermarkText', '別的文字');
    await applyMarkup(page);
    await page.click('#quickAddBtn');
    await openPreview(page);
    const before = await getPages(page);
    expect(await areMarked(page)).toEqual([false, false, true]);
    await download(page, () => page.click('#btnPreviewExportPdf'));

    await page.click('#btnPagesWatermark');
    await expect(page.locator('#markupPagesTitle')).toHaveText('💧 浮水印：全部 3 頁');
    await expect(page.locator('#markupTabs')).toBeHidden();
    await expect(page.locator('#markupApply')).toHaveText('套用到全部 3 頁');
    await page.click('[data-purpose="租屋"]');
    await page.click('#markupApply');
    await expect(page.locator('#appToast')).toHaveText('3 頁都有浮水印了');
    await expect(page.locator('#pdfPreviewModal')).toBeVisible();
    const marked = await getPages(page);
    expect(await areMarked(page)).toEqual([true, true, true]);
    expect((await readRegion(page, marked[0], [0.12, 0.63, 0.28, 0.87])).max).toBeLessThanOrEqual(8); // 遮蓋處沒有透出浮水印
    const rotated = await readRegion(page, marked[1], BLANK);
    expect(rotated.height).toBeGreaterThan(rotated.width);
    await expectDraft(page, { entries: 4, pages: 3 }); // 內容變了，要重新匯出

    // 每一頁都還能重新調整，看得到新的浮水印
    await page.locator('.pdf-page-image').nth(2).click();
    await page.click('#editPageBtn');
    await expect(info(page)).toContainText('僅供租屋使用');
    await page.click('#cancelEditBtn');

    // 移除後和加之前完全一樣（第 3 頁本來就有自己的，所以不比）
    await page.click('#btnPagesWatermark');
    await expect(page.locator('#watermarkText')).toHaveValue('僅供租屋使用');
    await page.click('[data-purpose=""]');
    await page.click('#markupApply');
    await expect(page.locator('#appToast')).toHaveText('已移除 3 頁的浮水印');
    const removed = await getPages(page);
    expect(await areMarked(page)).toEqual([false, false, false]);
    expect(removed[0] === before[0]).toBe(true);
    expect(removed[1] === before[1]).toBe(true);
    expect(dialogs).toEqual([]);
    expect(errors).toEqual([]);
});

test('每一頁浮水印：之後加的頁面自動加上，重新裁切和重拍也保留；下一份文件不會', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await addPages(page, 1);
    await openPreview(page);
    await markAll(page, '僅供開戶使用');
    await page.click('#btnClosePreview');

    await scan(page, { ...CARD, text: 'PAGE 2' });
    await expect(info(page)).toContainText('僅供開戶使用');
    await page.click('#reeditBtn');
    await crop(page);
    await expect(info(page)).toContainText('僅供開戶使用');
    await expect(info(page)).not.toContainText('清除');
    await page.click('#quickAddBtn');
    await openPreview(page);
    expect(await areMarked(page)).toEqual([true, true]);

    await page.locator('.pdf-page-image').nth(0).click();
    await page.click('#editPageBtn');
    await page.click('#reeditBtn');
    await crop(page);
    await expect(info(page)).toContainText('僅供開戶使用');
    await page.click('#cancelEditBtn');
    await answerDialog(page, '還沒更新', '放棄修改');

    await download(page, () => page.click('#btnPreviewExportPdf'));
    await page.click('#btnClosePreview');
    await page.click('#btnGallery');
    await answerDialog(page, '接下來這張是？', '開始新的一份');
    await scan(page);
    await expect(info(page)).toBeHidden();
    expect(await isMarked(page, await resultSrc(page))).toBe(false);
    expect(errors).toEqual([]);
});

test('每一頁浮水印：取消時每一頁都不變，返回鍵回到預覽', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await addPages(page, 2);
    await openPreview(page);
    const before = JSON.stringify(await getPages(page));
    await page.click('#btnPagesWatermark');
    await page.fill('#watermarkText', '測試');
    await page.goBack();
    await answerDialog(page, '剛才的浮水印還沒套用', '繼續編輯');
    await expect(page.locator('#watermarkText')).toHaveValue('測試');
    await page.goBack();
    await answerDialog(page, '剛才的浮水印還沒套用', '放棄修改');
    await expect(page.locator('#markupPanel')).toBeHidden();
    await expect(page.locator('#pdfPreviewModal')).toBeVisible();
    expect(JSON.stringify(await getPages(page)) === before).toBe(true);

    // 處理到一半取消
    await page.evaluate(() => {
        const toBlob = HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
            toBlob.call(this, blob => setTimeout(() => callback(blob), 800), ...args);
        };
    });
    await page.click('#btnPagesWatermark');
    await page.fill('#watermarkText', '測試');
    await page.click('#markupApply');
    await expect(page.locator('#markupApply')).toHaveText('處理中 2／2');
    await page.click('#markupCancel');
    await expect(page.locator('#markupPanel')).toBeHidden();
    await page.waitForTimeout(1200);
    expect(JSON.stringify(await getPages(page)) === before).toBe(true);
    await page.goBack();
    await expect(page.locator('#pdfPreviewModal')).toBeHidden();
    expect(errors).toEqual([]);
});

test('每一頁浮水印：重新打開後，還沒有的頁面可以加，已經有的不會重複加', async ({ page }) => {
    const { errors } = watchPage(page);
    const reopen = async (count) => {
        await page.waitForTimeout(400); // 等暫存寫完
        await page.reload();
        await page.locator('#choiceDialog').getByRole('button', { name: `繼續上次的 ${count} 頁` }).click();
        await waitForEngine(page);
        await openPreview(page);
    };
    await openApp(page);
    await scan(page, { ...CARD, text: 'PAGE 1' });
    await page.click('#watermarkBtn');
    await page.fill('#watermarkText', '別的文字');
    await applyMarkup(page);
    await addPage(page);
    await scan(page, { ...CARD, text: 'PAGE 2' });
    await page.click('#quickAddBtn');
    await expectDraft(page, { entries: 3, pages: 2 });
    await reopen(2);
    const before = await getPages(page);
    await markAll(page, '僅供開戶使用');
    await answerDialog(page, '第 1 頁的浮水印是重新打開 App 之前加的', '知道了');
    expect(await areMarked(page)).toEqual([true, true]);
    const after = await getPages(page);
    expect(after[0] === before[0]).toBe(true);
    await expectDraft(page, { entries: 3, pages: 2 });

    // 再關掉一次：之後加的頁面還是會加上，全部都不能更換時直接說明
    await reopen(2);
    await page.click('#btnPagesWatermark');
    await answerDialog(page, '不能更換', '知道了');
    await expect(page.locator('#markupPanel')).toBeHidden();
    await page.click('#btnClosePreview');
    await scan(page, { ...CARD, text: 'PAGE 3' });
    await expect(info(page)).toContainText('僅供開戶使用');
    expect(errors).toEqual([]);
});

test('每一頁浮水印：黑白文件加上後檔案還是很小', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await scan(page);
    const original = await resultSrc(page);
    await page.click('[data-filter="binarize"]');
    await expect.poll(async () => await resultSrc(page) !== original).toBe(true);
    await addPage(page);
    await openPreview(page);
    await markAll(page, '僅供開戶使用');
    const [src] = await getPages(page);
    expect(src.startsWith('data:image/png')).toBe(true);
    expect(await isMarked(page, src)).toBe(true);
    expect((await readRegion(page, src, BLANK)).max).toBe(255);
    await download(page, () => page.click('#btnPreviewExportPdf'));
    await expect(page.locator('#appToast')).toContainText('已儲存');
    expect(errors).toEqual([]);
});

for (const [width, height] of [[320, 568], [390, 664], [740, 340]]) {
    test(`每一頁浮水印：${width}×${height} 不用捲動`, async ({ page }) => {
        watchPage(page);
        await page.addInitScript(() => { navigator.canShare = () => true; });
        await page.setViewportSize({ width, height });
        await openApp(page);
        await addPages(page, 2);
        await openPreview(page);
        expect(await findLayoutProblems(page)).toEqual([]);
        await page.click('#btnPagesWatermark');
        for (const id of ['#markupPagesTitle', '#watermarkText', '#markupCancel', '#markupApply', '#markupCanvas']) {
            await expect(page.locator(id)).toBeInViewport({ ratio: 1 });
        }
        const isCut = await page.locator('#markupApply').evaluate(el => el.scrollWidth > el.clientWidth + 1 || el.offsetHeight > 60);
        expect(isCut).toBe(false);
    });
}
