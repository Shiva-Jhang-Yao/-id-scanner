import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import {
    addPage, answerDialog, applyMarkup, CARD, createPhoto, crop, DATE, download, dragOnMarkup, EMPTY_DRAFT,
    expectDraft, findLayoutProblems, openApp, readRegion, resultSrc, scan, waitForEngine, watchPage
} from './helpers.js';

const BACK = { ...CARD, paper: '#c8d8f0', text: 'BACK' };
const upload = async (page, photo) => ({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: photo ? await createPhoto(page, photo) : Buffer.from('不是圖片') });
const ready = page => page.waitForFunction(() => !document.getElementById('editorCard').classList.contains('is-hidden')
    && document.getElementById('imageAnalysisTitle').textContent === '分析完成', null, { timeout: 40_000 });
const clearStatus = page => page.evaluate(() => { document.getElementById('imageAnalysisTitle').textContent = ''; });

// 按下按鈕打開相機或相簿，選好照片並裁切
async function capture(page, button, photo) {
    await clearStatus(page);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click(button)]);
    await chooser.setFiles(await upload(page, photo));
    await ready(page);
    await crop(page);
}
const sideSrc = (page, i) => page.locator('.card-side img').nth(i).getAttribute('src');
const finishSide = page => page.click('#cardSideDoneBtn');

test('證件正反面：拍正面、接著直接拍反面，存成一張 A4', async ({ page }) => {
    const { dialogs, errors } = watchPage(page);
    await openApp(page);
    await page.click('#btnCardMode');
    await expect(page.locator('#cardModeHint')).toContainText('正面朝上');
    await capture(page, '#cardCameraBtn', CARD);
    await expect(page.locator('#resultTitle')).toHaveText('調整 · 證件正面');
    for (const id of ['#toExportBtn', '#quickAddBtn']) await expect(page.locator(id)).toBeHidden();
    await expect(page.locator('#cardSideDoneBtn')).toHaveText('✓ 正面完成，接著掃反面');
    const front = await resultSrc(page);

    await capture(page, '#cardSideDoneBtn', BACK); // 不用再按一次，相機直接打開
    await expect(page.locator('#resultTitle')).toHaveText('調整 · 證件反面');
    await expect(page.locator('#cardSideDoneBtn')).toHaveText('✓ 反面完成');
    const back = await resultSrc(page);
    await finishSide(page);

    expect(await sideSrc(page, 0) === front).toBe(true);
    expect(await sideSrc(page, 1) === back).toBe(true);
    await expect(page.locator('#cardCapture')).toBeHidden();
    await page.fill('#cardFileName', '身分證');
    const file = await download(page, () => page.click('#cardSaveBtn'));
    expect(file.suggestedFilename()).toBe(`身分證_${DATE}.pdf`);
    const pdf = await readFile(await file.path(), 'latin1');
    expect(pdf.match(/\/Type \/Page\b(?!s)/g)).toHaveLength(1);
    expect(pdf.match(/\/Subtype \/Image/g)).toHaveLength(2);
    await expect(page.locator('#cardModeHint')).toContainText('已經匯出');

    await page.click('#cardSwapBtn');
    expect(await sideSrc(page, 0) === back).toBe(true);
    expect(errors).toEqual([]);
    expect(dialogs).toEqual([]);

    // 換一個人的證件：不會沿用頁面和檔名
    await page.click('#cardRestartBtn');
    await answerDialog(page, '還沒儲存', '放棄，再掃一組'); // 對調後還沒匯出
    await expect(page.locator('.card-side.is-filled')).toHaveCount(0);
    await page.click('#cardExitBtn');
    await expect(page.locator('#uploadCard')).toBeVisible();
});

test('證件正反面：相簿一次選兩張，多選的不使用', async ({ page }) => {
    watchPage(page);
    await openApp(page);
    await page.click('#btnCardMode');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#cardGalleryBtn')]);
    await clearStatus(page);
    await chooser.setFiles([await upload(page, CARD), await upload(page, BACK), await upload(page, CARD)]);
    await ready(page);
    await expect(page.locator('#appToast')).toHaveText('只使用前 2 張照片');
    await expect(page.locator('#btnSkipPhoto')).toBeHidden();
    await crop(page);
    await clearStatus(page);
    await finishSide(page);
    await expect(page.locator('#queueText')).toHaveText('🪪 證件反面');
    await ready(page);
    await crop(page);
    await finishSide(page);
    await expect(page.locator('.card-side.is-filled')).toHaveCount(2);
    await expect(page.locator('#cardExport')).toBeVisible();
    await expect(page.locator('#pdfPreviewModal')).toBeHidden();
});

test('證件正反面：第一張讀不到時停下來，不會把反面當成正面', async ({ page }) => {
    watchPage(page);
    await openApp(page);
    await page.click('#btnCardMode');
    await page.setInputFiles('#galleryInput', [await upload(page, null), await upload(page, BACK)]);
    await answerDialog(page, '正面無法讀取', '知道了');
    await page.waitForTimeout(500);
    await expect(page.locator('#cardModeCard')).toBeVisible();
    await expect(page.locator('#cardCameraBtn')).toBeEnabled();
    await expect(page.locator('.card-side.is-filled')).toHaveCount(0);
});

test('證件正反面：反面沿用正面的濾鏡和浮水印，遮蓋不沿用', async ({ page }) => {
    watchPage(page);
    await openApp(page);
    await page.click('#btnCardMode');
    await capture(page, '#cardGalleryBtn', CARD);
    const original = await resultSrc(page);
    await page.click('[data-filter="grayscale"]');
    await expect.poll(async () => await resultSrc(page) !== original).toBe(true);
    await page.click('#redactBtn');
    await dragOnMarkup(page, [0.1, 0.6], [0.4, 0.9]);
    await page.click('#markupTabWatermark');
    await page.fill('#watermarkText', '僅供測試使用');
    await applyMarkup(page);
    await finishSide(page);
    await expect(page.locator('#cardModeHint')).toContainText('第 2 步'); // 用相簿時不會自己打開相機
    expect((await readRegion(page, await sideSrc(page, 0), [0.13, 0.63, 0.37, 0.87])).max).toBeLessThanOrEqual(8);

    await capture(page, '#cardGalleryBtn', BACK);
    await expect(page.locator('#filterPresets [aria-pressed="true"]')).toHaveText('黑白');
    await expect(page.locator('#resultMarkupInfo')).toContainText('僅供測試使用');
    await expect(page.locator('#resultMarkupInfo')).not.toContainText('已遮蓋');
    await expect(page.locator('#resultMarkupInfo')).not.toContainText('清除');
});

test('證件正反面：只要正面、重拍，以及不像證件時的提醒', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await page.click('#btnCardMode');
    await expect(page.locator('#cardFrontOnlyBtn')).toBeHidden();
    await capture(page, '#cardGalleryBtn', { ...CARD, quad: [[300, 200], [1100, 200], [1100, 1000], [300, 1000]] }); // 正方形
    await finishSide(page);
    await expect(page.locator('#cardModeWarning')).toContainText('正面不像證件');
    await page.click('#cardFrontOnlyBtn');
    await expect(page.locator('#cardExport')).toBeVisible();
    await expect(page.locator('#cardSwapBtn')).toBeHidden();

    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('.card-side button >> nth=0')]);
    await clearStatus(page);
    await chooser.setFiles(await upload(page, CARD));
    await ready(page);
    await crop(page);
    await expect(page.locator('#cardSideDoneBtn')).toHaveText('✓ 正面完成');
    await finishSide(page);
    await expect(page.locator('#cardModeWarning')).toBeHidden();
    expect((await download(page, () => page.click('#cardSaveBtn'))).suggestedFilename()).toBe(`證件影本_${DATE}.pdf`);
    expect(errors).toEqual([]);
});

test('證件正反面：返回鍵一層一層退，不影響原本的多頁文件', async ({ page }) => {
    const { dialogs, errors } = watchPage(page);
    await openApp(page);
    await scan(page);
    await addPage(page, '合約');
    await page.click('#btnCardMode');
    await expect(page.locator('#pdfCart')).toBeHidden();
    await capture(page, '#cardGalleryBtn', CARD);
    await finishSide(page);
    await capture(page, '#cardGalleryBtn', BACK);
    await page.goBack();
    await expect(page.locator('#editorCard')).toBeVisible();
    await page.goBack();
    await expect(page.locator('#cardModeCard')).toBeVisible();
    await expect(page.locator('.card-side.is-filled')).toHaveCount(1); // 正面還在
    await page.goBack();
    await answerDialog(page, '還沒儲存', '留在這裡');
    await expect(page.locator('.card-side.is-filled')).toHaveCount(1);
    await page.goBack();
    await answerDialog(page, '還沒儲存', '放棄並離開');
    await expect(page.locator('#uploadCard')).toBeVisible();
    expect(dialogs).toEqual([]);

    await expect(page.locator('#pdfPageCount')).toHaveText('1');
    await page.click('#pdfBadgeToggle');
    await expect(page.locator('#pagesFileName')).toHaveValue('合約');
    await page.click('#btnClosePreview');
    await scan(page);
    await expect(page.locator('#toExportBtn')).toBeVisible(); // 回到一般模式
    await expect(page.locator('#cardSideDoneBtn')).toBeHidden();
    expect(errors).toEqual([]);
});

const CARD_DRAFT = 'id-scanner-card';
const answer = (page, name) => page.locator('#choiceDialog').getByRole('button', { name }).click();

test('證件暫存：拍反面時網頁被關掉，可以接著掃反面，匯出後刪除', async ({ page }) => {
    const { dialogs, errors } = watchPage(page);
    await openApp(page);
    await page.click('#btnCardMode');
    await capture(page, '#cardCameraBtn', CARD);
    await page.click('[data-filter="grayscale"]');
    await expect(page.locator('#resultCard')).not.toHaveClass(/is-busy/);
    await page.click('#watermarkBtn');
    await page.fill('#watermarkText', '僅供測試使用');
    await applyMarkup(page);
    const front = await resultSrc(page);
    await Promise.all([page.waitForEvent('filechooser'), finishSide(page)]); // 相機打開了
    await expectDraft(page, { entries: 2, pages: 1 }, CARD_DRAFT);

    for (let i = 0; i < 2; i++) { // 連續被關掉兩次也一樣
        await page.reload();
        await expect(page.locator('#choiceMessage')).toContainText('上次掃好的證件正面還沒匯出');
        await answer(page, '繼續上次的證件');
        await waitForEngine(page);
        await expect(page.locator('#cardModeHint')).toContainText('第 2 步');
    }
    expect(dialogs).toEqual([]); // 已經存好了，重新載入前不用再警告
    expect(await sideSrc(page, 0) === front).toBe(true);
    await capture(page, '#cardCameraBtn', BACK);
    await expect(page.locator('#filterPresets [aria-pressed="true"]')).toHaveText('黑白');
    await expect(page.locator('#resultMarkupInfo')).toContainText('僅供測試使用');
    const back = await resultSrc(page);
    await finishSide(page);
    await page.click('#cardSwapBtn');
    await expectDraft(page, { entries: 3, pages: 2 }, CARD_DRAFT);

    await page.waitForTimeout(300);
    await page.reload();
    await expect(page.locator('#choiceMessage')).toContainText('上次掃好的證件正反面');
    await answer(page, '繼續上次的證件');
    await expect(page.locator('#cardExport')).toBeVisible();
    expect(await sideSrc(page, 0) === back).toBe(true); // 對調過的順序
    await waitForEngine(page);
    await download(page, () => page.click('#cardSaveBtn'));
    await expectDraft(page, EMPTY_DRAFT, CARD_DRAFT);
    await page.goBack();
    await expect(page.locator('#uploadCard')).toBeVisible();
    expect(errors).toEqual([]);
    expect(dialogs).toEqual([]);
});

test('證件暫存：離開、再掃一組或選擇刪除後，手機裡不會留下圖片', async ({ page }) => {
    watchPage(page);
    await openApp(page);
    const scanFront = async () => {
        await capture(page, '#cardGalleryBtn', CARD);
        await finishSide(page);
        await expectDraft(page, { entries: 2, pages: 1 }, CARD_DRAFT);
    };
    await page.click('#btnCardMode');
    await scanFront();
    await page.click('#cardFrontOnlyBtn');
    await page.click('#cardRestartBtn');
    await answerDialog(page, '還沒儲存', '放棄，再掃一組');
    await expectDraft(page, EMPTY_DRAFT, CARD_DRAFT);
    await scanFront();
    await page.click('#cardExitBtn');
    await answerDialog(page, '還沒儲存', '放棄並離開');
    await expectDraft(page, EMPTY_DRAFT, CARD_DRAFT);
    await page.click('#btnCardMode');
    await scanFront();
    await page.reload();
    await answer(page, '刪除，重新開始');
    await expectDraft(page, EMPTY_DRAFT, CARD_DRAFT);
    await expect(page.locator('#uploadCard')).toBeVisible();
});

test('證件暫存：和多頁文件分開，兩邊都能繼續', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await scan(page);
    await addPage(page);
    await page.click('#btnCardMode');
    await capture(page, '#cardGalleryBtn', CARD);
    await finishSide(page);
    await page.click('#cardFrontOnlyBtn');
    await expectDraft(page, { entries: 2, pages: 1 }, CARD_DRAFT);
    await page.waitForTimeout(300);
    await page.reload();
    await answer(page, '繼續上次的 1 頁');
    await answer(page, '繼續上次的證件');
    await waitForEngine(page);
    await expect(page.locator('#cardExport')).toBeVisible(); // 只要正面，不用再選一次
    await download(page, () => page.click('#cardSaveBtn'));
    await page.click('#cardExitBtn');
    await expect(page.locator('#pdfPageCount')).toHaveText('1');
    await expectDraft(page, { entries: 2, pages: 1 }); // 匯出證件不影響多頁文件
    expect(errors).toEqual([]);
});

for (const [width, height] of [[320, 568], [390, 664], [412, 800], [740, 340]]) {
    test(`版面：${width} × ${height} 的證件模式不用捲動，按鈕都看得到`, async ({ page }) => {
        await page.addInitScript(() => { navigator.canShare = () => true; });
        await page.setViewportSize({ width, height });
        await openApp(page);
        const check = async step => expect(await findLayoutProblems(page), step).toEqual([]);
        await page.click('#btnCardMode');
        await check('第 1 步');
        await capture(page, '#cardGalleryBtn', { ...CARD, quad: [[300, 200], [1100, 200], [1100, 1000], [300, 1000]] }); // 會多一行提醒
        await check('調整正面');
        await finishSide(page);
        await check('第 2 步');
        await capture(page, '#cardGalleryBtn', BACK);
        await finishSide(page);
        await check('完成');
    });
}
