import { test, expect } from '@playwright/test';
import {
    addPage, answerDialog, CARD, download, EMPTY_DRAFT as EMPTY, expectDraft, openApp, scan, waitForEngine,
    watchPage
} from './helpers.js';

const choose = (page, name) => page.locator('#choiceDialog').getByRole('button', { name }).click();

async function scanPages(page, count) {
    for (let i = 0; i < count; i++) {
        await scan(page, { ...CARD, text: `PAGE ${i + 1}` });
        if (i) await page.click('#quickAddBtn');
        else await addPage(page);
    }
    await expectDraft(page, { entries: count + 1, pages: count });
}
const thumbnails = page => page.locator('#pdfPreviewGallery img').evaluateAll(images => images.map(image => image.src));

test('暫存：網頁被關掉重開後可以繼續，順序不變，匯出後刪除', async ({ page }) => {
    const { dialogs, errors } = watchPage(page);
    await openApp(page);
    await scanPages(page, 2);
    await page.click('#pdfBadgeToggle');
    await page.getByRole('button', { name: '第 1 頁往後移' }).click();
    const before = await thumbnails(page);
    await page.waitForTimeout(300);

    await page.reload();
    await expect(page.locator('#choiceMessage')).toContainText('上次有 2 頁還沒匯出');
    expect(dialogs).toEqual([]); // 已經存好了，重新載入前不用再警告
    await choose(page, '繼續上次的 2 頁');
    await waitForEngine(page);
    await expect(page.locator('#pdfPageCount')).toHaveText('2');
    await page.click('#pdfBadgeToggle');
    expect(JSON.stringify(await thumbnails(page)) === JSON.stringify(before)).toBe(true);
    await page.click('#btnClosePreview');

    await scan(page);
    await page.click('#quickAddBtn');
    await expectDraft(page, { entries: 4, pages: 3 });
    await page.click('#pdfBadgeToggle');
    await download(page, () => page.click('#btnPreviewExportPdf'));
    await expectDraft(page, EMPTY);
    await page.reload();
    await waitForEngine(page);
    await expect(page.locator('#choiceDialog')).toBeHidden();
    await expect(page.locator('#pdfCart')).toBeHidden();
    expect(errors).toEqual([]);
});

test('暫存：重新打開後，下一頁還是沿用同樣的濾鏡', async ({ page }) => {
    watchPage(page);
    await openApp(page);
    await scan(page);
    await page.click('[data-filter="grayscale"]');
    await expect(page.locator('#resultCard')).not.toHaveClass(/is-busy/);
    await addPage(page);
    await expectDraft(page, { entries: 2, pages: 1 });
    await page.reload();
    await choose(page, '繼續上次的 1 頁');
    await waitForEngine(page);
    await scan(page);
    await expect(page.locator('#filterPresets [aria-pressed="true"]')).toHaveText('黑白');
});

test('暫存：選擇刪除或清空後，手機裡不會留下圖片', async ({ page }) => {
    watchPage(page);
    await openApp(page);
    await scanPages(page, 2);
    await page.click('#pdfBadgeToggle');
    await page.getByRole('button', { name: '刪除第 1 頁' }).click();
    await expectDraft(page, { entries: 2, pages: 1 });
    await page.reload();
    await choose(page, '刪除，重新開始');
    await expectDraft(page, EMPTY);
    await expect(page.locator('#pdfCart')).toBeHidden();

    await waitForEngine(page);
    await scanPages(page, 1);
    await page.click('#pdfBadgeToggle');
    await page.click('#btnPreviewClear');
    await answerDialog(page, '要清空已掃描的 1 頁嗎', '清空全部');
    await expectDraft(page, EMPTY);
});

test('暫存：超過 24 小時自動刪除，不再詢問', async ({ page }) => {
    watchPage(page);
    await openApp(page);
    await scanPages(page, 1);
    await page.evaluate(() => new Promise((resolve) => {
        const open = indexedDB.open('id-scanner');
        open.onsuccess = () => {
            const store = open.result.transaction('draft', 'readwrite').objectStore('draft');
            const meta = store.get('meta');
            meta.onsuccess = () => store.put({ ...meta.result, savedAt: Date.now() - 25 * 60 * 60 * 1000 }, 'meta');
            store.transaction.oncomplete = () => { open.result.close(); resolve(); };
        };
    }));
    await page.reload();
    await expectDraft(page, EMPTY);
    await expect(page.locator('#choiceDialog')).toBeHidden();
});

test('暫存：同時開兩個分頁，不會互相蓋掉', async ({ page, context }) => {
    watchPage(page);
    await openApp(page);
    await scanPages(page, 1);
    const other = await context.newPage();
    watchPage(other);
    await openApp(other);
    await other.waitForTimeout(3500); // 等不到就放棄暫存
    await expect(other.locator('#choiceDialog')).toBeHidden();
    await scan(other);
    await addPage(other);
    await other.waitForTimeout(500);
    await expectDraft(page, { entries: 2, pages: 1 });
    await other.close({ runBeforeUnload: false });
    await page.reload();
    await expect(page.locator('#choiceMessage')).toContainText('上次有 1 頁');
});

test('暫存：瀏覽器不允許儲存時，掃描和匯出照常運作', async ({ page }) => {
    const { errors } = watchPage(page);
    await page.addInitScript(() => { IDBFactory.prototype.open = () => { throw new DOMException('denied', 'SecurityError'); }; });
    await openApp(page);
    await scan(page);
    await addPage(page);
    await page.click('#pdfBadgeToggle');
    await download(page, () => page.click('#btnPreviewExportPdf'));
    expect(errors).toEqual([]);
});

test('暫存：手機空間不足時提醒先匯出，連續失敗只提醒一次', async ({ page }) => {
    const { errors } = watchPage(page);
    await page.addInitScript(() => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...args) {
            if (window.isFull) throw new DOMException('full', 'QuotaExceededError');
            return put.apply(this, args);
        };
        window.isFull = true;
    });
    await openApp(page);
    await scan(page);
    await addPage(page);
    await answerDialog(page, '手機空間不足，掃好的沒辦法暫存。請先匯出', '知道了');
    await scan(page, { ...CARD, text: 'PAGE 2' });
    await page.click('#quickAddBtn');
    await expect(page.locator('#pdfPageCount')).toHaveText('2');
    await page.waitForTimeout(300);
    await expect(page.locator('#choiceDialog')).toBeHidden();

    // 有空間之後恢復暫存，再失敗時會再提醒
    await page.evaluate(() => { window.isFull = false; });
    await scan(page, { ...CARD, text: 'PAGE 3' });
    await page.click('#quickAddBtn');
    await expectDraft(page, { entries: 4, pages: 3 });
    await page.evaluate(() => { window.isFull = true; });
    await scan(page, { ...CARD, text: 'PAGE 4' });
    await page.click('#quickAddBtn');
    await answerDialog(page, '手機空間不足', '知道了');
    expect(errors).toEqual([]);
});
