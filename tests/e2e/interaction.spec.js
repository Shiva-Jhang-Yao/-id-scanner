import { test, expect } from '@playwright/test';
import {
    addPage, answerDialog, CARD, createPhoto, crop, DATE, download, EMPTY_DRAFT, expectDraft, findLayoutProblems,
    openApp, scan, toExport, waitForEngine, watchPage
} from './helpers.js';

const toast = page => page.locator('#appToast');
const undo = page => page.locator('#appToast').getByRole('button', { name: '復原' });
const getPages = page => page.locator('.pdf-page-image').evaluateAll(images => images.map(image => image.src));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b); // 失敗時才不會印出整張圖片

// action 會打開相機；拍好並裁切
async function shoot(page, action, text) {
    await page.evaluate(() => { document.getElementById('imageAnalysisTitle').textContent = ''; });
    const buffer = await createPhoto(page, { ...CARD, text });
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), action()]);
    expect(await chooser.element().getAttribute('id')).toBe('cameraInput');
    await chooser.setFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer });
    await expect(page.locator('#imageAnalysisTitle')).toHaveText('分析完成', { timeout: 40_000 });
    await crop(page);
}

async function scanPages(page, texts) {
    for (const text of texts) {
        await scan(page, { ...CARD, text });
        await addPage(page);
    }
}

test('存檔後告訴使用者存好了，接著主要按鈕變成下一張', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await scan(page);
    await toExport(page);
    await expect(page.locator('#saveBtn')).toHaveClass(/button-primary/);
    await page.fill('#resultFileName', '身分證');
    await download(page, () => page.click('#saveBtn'));
    await expect(toast(page)).toHaveText(`✓ 已儲存「身分證_${DATE}.jpg」`);
    await expect(page.locator('#btnNextScan')).toHaveClass(/button-primary/);
    await expect(page.locator('#saveBtn')).not.toHaveClass(/button-primary/);

    await page.click('#backToAdjustBtn'); // 又改了內容，還沒存
    await page.click('#rotateResultBtn');
    await expect(page.locator('#resultCard')).not.toHaveClass(/is-busy/);
    await toExport(page);
    await expect(page.locator('#saveBtn')).toHaveClass(/button-primary/);
    await expect(page.locator('#btnNextScan')).not.toHaveClass(/button-primary/);

    await addPage(page);
    await page.click('#pdfBadgeToggle');
    await download(page, () => page.click('#btnPreviewExportPdf'));
    await expect(toast(page)).toHaveText(`✓ 已儲存「身分證_${DATE}.pdf」`);
    // 沒有被多頁預覽蓋住
    expect(await toast(page).evaluate((el) => {
        const { left, top, width, height } = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    })).toBe(true);
    expect(errors).toEqual([]);
});

test('多頁連續拍：加入後直接打開相機，不拍了就顯示多頁預覽', async ({ page }) => {
    const { dialogs, errors } = watchPage(page);
    await openApp(page);
    await shoot(page, () => page.click('.btn-primary-cam'), 'PAGE 1');
    await toExport(page);
    await expect(page.locator('#addToPdfBtn')).toHaveText('加入多頁，接著拍');
    await shoot(page, () => page.click('#addToPdfBtn'), 'PAGE 2');
    await expect(page.locator('#quickAddBtn')).toHaveText('加入第 2 頁，接著拍');
    await Promise.all([page.waitForEvent('filechooser'), page.click('#quickAddBtn')]);
    await expectDraft(page, { entries: 3, pages: 2 });
    const cancelCamera = () => page.evaluate(() => document.getElementById('cameraInput').dispatchEvent(new Event('cancel')));
    await cancelCamera();
    await expect(page.locator('#pdfPreviewModal')).toBeVisible();
    expect((await getPages(page)).length).toBe(2);

    // 自己按拍攝又取消，不要跳出預覽
    await page.click('#btnClosePreview');
    await Promise.all([page.waitForEvent('filechooser'), page.click('.btn-primary-cam')]);
    await cancelCamera();
    await expect(page.locator('#pdfPreviewModal')).toBeHidden();

    // 從相簿選的不會打開相機
    let opened = false;
    page.on('filechooser', () => { opened = true; });
    await scan(page);
    await expect(page.locator('#quickAddBtn')).toHaveText('加入第 3 頁');
    await page.click('#quickAddBtn');
    await expect(page.locator('#uploadCard')).toBeVisible();
    await page.waitForTimeout(300);
    expect(opened).toBe(false);
    expect(dialogs).toEqual([]);
    expect(errors).toEqual([]);
});

test('刪除頁面：不用確認，可以復原到原本的位置，還能重新調整', async ({ page }) => {
    const { dialogs, errors } = watchPage(page);
    await openApp(page);
    await scanPages(page, ['ONE', 'TWO', 'THREE']);
    await page.click('#pdfBadgeToggle');
    const before = await getPages(page);
    await page.getByRole('button', { name: '刪除第 2 頁' }).click();
    await expect(toast(page)).toContainText('已刪除第 2 頁');
    expect(same(await getPages(page), [before[0], before[2]])).toBe(true);
    await expectDraft(page, { entries: 3, pages: 2 }); // 手機裡的也立刻刪除
    await undo(page).click();
    await expect(toast(page)).toBeHidden();
    expect(same(await getPages(page), before)).toBe(true);
    await expectDraft(page, { entries: 4, pages: 3 });
    await page.locator('.pdf-page-image').nth(1).click();
    await expect(page.locator('#editPageBtn')).toBeVisible();
    await page.click('#resultViewerClose');
    expect(dialogs).toEqual([]);
    expect(errors).toEqual([]);
});

test('刪除最後一頁：檔名也能復原；清空或換畫面後不能再復原', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await scan(page);
    await addPage(page, '合約');
    await page.click('#pdfBadgeToggle');
    await page.click('.pdf-delete-btn');
    await expect(page.locator('#pdfPreviewModal')).toBeHidden();
    await expectDraft(page, EMPTY_DRAFT);
    await undo(page).click();
    await expect(page.locator('#pdfPreviewModal')).toBeVisible();
    await expect(page.locator('#pagesFileName')).toHaveValue('合約');
    await expect(page.locator('#pdfPageCount')).toHaveText('1');

    await page.click('.pdf-delete-btn');
    await expect(undo(page)).toBeVisible();
    await scan(page); // 開始掃描另一份
    await expect(undo(page)).toBeHidden();
    await addPage(page);
    await scan(page);
    await addPage(page);
    await page.click('#pdfBadgeToggle');
    await page.click('.pdf-delete-btn >> nth=0');
    await expect(undo(page)).toBeVisible();
    await page.click('#btnPreviewClear', { force: true, position: { x: 4, y: 4 } });
    await answerDialog(page, '不能復原', '清空全部');
    await expect(page.locator('#pdfPreviewModal')).toBeHidden();
    await expect(undo(page)).toBeHidden();
    await expectDraft(page, EMPTY_DRAFT);
    expect(errors).toEqual([]);
});

test.describe('放大檢視翻頁', () => {
    test.use({ hasTouch: true });
    test('按鈕和左右滑都可以，放大時不會翻頁', async ({ page, context }) => {
        const { errors } = watchPage(page);
        await openApp(page);
        await scanPages(page, ['ONE', 'TWO', 'THREE']);
        await page.click('#pdfBadgeToggle');
        const pages = await getPages(page);
        const image = page.locator('#resultViewerImage'), text = page.locator('#pageViewerText');
        const shows = async (number) => {
            await expect(text).toHaveText(`${number}／3 頁`);
            await expect(image).toHaveClass('is-fit');
            expect(await image.getAttribute('src') === pages[number - 1]).toBe(true);
        };
        await page.locator('.pdf-page-image').nth(0).click();
        await shows(1);
        await expect(page.locator('#viewerPrevBtn')).toBeDisabled();
        await page.click('#viewerNextBtn');
        await shows(2);

        const client = await context.newCDPSession(page);
        const swipe = async (from, to) => {
            const point = x => [{ x, y: 300 }];
            await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(from) });
            for (const t of [0.3, 0.6, 1]) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(from + (to - from) * t) });
            await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };
        await swipe(300, 100);
        await shows(3);
        await expect(page.locator('#viewerNextBtn')).toBeDisabled();
        await swipe(300, 100); // 最後一頁了
        await shows(3);
        await swipe(100, 300);
        await shows(2);
        await image.click();
        await expect(image).not.toHaveClass('is-fit');
        await swipe(300, 100); // 放大後是移動圖片
        await expect(text).toHaveText('2／3 頁');
        await page.click('#editPageBtn'); // 調整的是目前看的這一頁
        await expect(page.locator('#resultTitle')).toHaveText('調整 · 第 2 頁');
        expect(errors).toEqual([]);
    });
});

for (const [width, height] of [[320, 568], [412, 760], [740, 340]]) {
    test(`互動：${width}×${height} 的按鈕都放得下`, async ({ page }) => {
        watchPage(page);
        await page.setViewportSize({ width, height });
        await openApp(page);
        await shoot(page, () => page.click('.btn-primary-cam'), 'PAGE 1');
        await toExport(page);
        expect(await findLayoutProblems(page)).toEqual([]);
        await shoot(page, () => page.click('#addToPdfBtn'), 'PAGE 2');
        expect(await findLayoutProblems(page)).toEqual([]);
        await Promise.all([page.waitForEvent('filechooser'), page.click('#quickAddBtn')]);
        const inBar = () => page.locator('#pageViewerBar').evaluate(bar => [...bar.children].filter(el => el.offsetWidth)
            .every(el => el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth + 1) && bar.offsetHeight <= 72);
        await page.click('#pdfBadgeToggle');
        await page.locator('.pdf-page-image').nth(0).click();
        await expect(page.locator('#editPageBtn')).toBeVisible();
        expect(await inBar()).toBe(true);
        await page.waitForTimeout(300);
        await page.reload();
        await page.locator('#choiceDialog').getByRole('button', { name: '繼續上次的 2 頁' }).click();
        await waitForEngine(page);
        await page.click('#pdfBadgeToggle');
        await page.locator('.pdf-page-image').nth(0).click();
        await expect(page.locator('#pageViewerNote')).toBeVisible();
        expect(await inBar()).toBe(true);
    });
}
