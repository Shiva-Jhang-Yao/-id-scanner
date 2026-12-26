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

const view = (page, name) => page.getByRole('button', { name: `放大${name}` }).click();
const filter = page => page.locator('#filterPresets [aria-pressed="true"]');
async function editSide(page, name) {
    await view(page, name);
    await page.click('#editPageBtn');
    await expect(page.locator('#resultCard')).toBeVisible();
    await expect(page.locator('#resultTitle')).toHaveText(`調整 · 證件${name}`);
}
async function pickFilter(page, name) {
    const before = await resultSrc(page);
    await page.click(`[data-filter="${name}"]`);
    await expect.poll(async () => await resultSrc(page) !== before).toBe(true);
    await expect(page.locator('#resultCard')).not.toHaveClass(/is-busy/);
}
const getSides = async page => [await sideSrc(page, 0), await sideSrc(page, 1)];

test('證件放大：點圖片看整面，可以翻到另一面，返回鍵只關掉放大檢視', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await page.click('#btnCardMode');
    await capture(page, '#cardGalleryBtn', CARD);
    await finishSide(page);
    await view(page, '正面');
    await expect(page.locator('#pageViewerText')).toHaveText('正面');
    for (const id of ['#viewerPrevBtn', '#viewerNextBtn']) await expect(page.locator(id)).toBeDisabled(); // 還沒有反面
    await page.goBack();
    await expect(page.locator('#resultViewer')).toBeHidden();
    await expect(page.locator('#cardModeCard')).toBeVisible();

    await capture(page, '#cardGalleryBtn', BACK);
    await finishSide(page);
    await page.getByRole('button', { name: '放大正面' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#resultViewerImage')).toHaveClass('is-fit');
    await page.getByRole('button', { name: '下一面' }).click();
    await expect(page.locator('#pageViewerText')).toHaveText('反面');
    const [, back] = await getSides(page);
    expect(await page.locator('#resultViewerImage').getAttribute('src') === back).toBe(true);
    await page.click('#resultViewerImage');
    await expect(page.locator('#resultViewerImage')).not.toHaveClass('is-fit');
    await page.keyboard.press('Escape');
    await expect(page.locator('#cardExport')).toBeVisible();
    expect(errors).toEqual([]);
});

test('證件重新調整：設定都還在，取消時維持原樣，更新後只換那一面', async ({ page }) => {
    const { dialogs, errors } = watchPage(page);
    await openApp(page);
    await page.click('#btnCardMode');
    await capture(page, '#cardGalleryBtn', CARD);
    await pickFilter(page, 'grayscale');
    await page.click('#redactBtn');
    await dragOnMarkup(page, [0.1, 0.6], [0.4, 0.9]);
    await page.click('#markupTabWatermark');
    await page.fill('#watermarkText', '僅供租屋使用');
    await applyMarkup(page);
    await finishSide(page);
    await capture(page, '#cardGalleryBtn', BACK);
    await pickFilter(page, 'none');
    await finishSide(page);
    await download(page, () => page.click('#cardSaveBtn'));
    await expect(page.locator('#cardModeHint')).toContainText('已經匯出');
    const before = await getSides(page);

    // 沒有修改：取消、返回鍵、直接按更新，都不變，也不用重新匯出
    for (const leave of [() => page.click('#cancelEditBtn'), () => page.goBack(), () => finishSide(page)]) {
        await editSide(page, '正面');
        expect(await resultSrc(page) === before[0]).toBe(true);
        await expect(filter(page)).toHaveText('黑白');
        await expect(page.locator('#resultMarkupInfo')).toContainText('已遮蓋 1 處');
        await expect(page.locator('#cardSideDoneBtn')).toHaveText('✓ 更新正面');
        for (const id of ['#toExportBtn', '#quickAddBtn']) await expect(page.locator(id)).toBeHidden();
        await leave();
        await expect(page.locator('#cardModeHint')).toContainText('已經匯出');
        expect(JSON.stringify(await getSides(page)) === JSON.stringify(before)).toBe(true);
    }

    // 改了又放棄
    await editSide(page, '正面');
    await pickFilter(page, 'none');
    await page.goBack();
    await answerDialog(page, '這一面的修改還沒更新', '放棄修改');
    await expect(page.locator('#cardExport')).toBeVisible();
    expect(JSON.stringify(await getSides(page)) === JSON.stringify(before)).toBe(true);

    // 換濾鏡再更新：遮蓋還在，要重新匯出，暫存也跟著更新
    await editSide(page, '正面');
    await pickFilter(page, 'none');
    await finishSide(page);
    const after = await getSides(page);
    expect(after[0] !== before[0]).toBe(true);
    expect(after[1] === before[1]).toBe(true);
    expect((await readRegion(page, after[0], [0.13, 0.63, 0.37, 0.87])).max).toBeLessThanOrEqual(8);
    await expect(page.locator('#cardModeHint')).not.toContainText('已經匯出');
    await expectDraft(page, { entries: 3, pages: 2 }, CARD_DRAFT);

    // 對調後還是各自的設定；重新裁切會清除遮蓋，留下這一面自己的浮水印
    await page.click('#cardSwapBtn');
    await editSide(page, '反面');
    await expect(page.locator('#resultMarkupInfo')).toContainText('已遮蓋 1 處');
    await page.click('#reeditBtn');
    await expect(page.locator('#queueText')).toHaveText('🪪 證件反面');
    await expect(page.locator('#btnRetake')).toHaveText('取消');
    await crop(page);
    await expect(page.locator('#resultMarkupInfo')).toContainText('之前的遮蓋已經清除');
    await expect(page.locator('#resultMarkupInfo')).toContainText('僅供租屋使用');
    await finishSide(page);
    expect(await sideSrc(page, 0) === before[1]).toBe(true);
    expect(dialogs).toEqual([]);
    expect(errors).toEqual([]);
});

test('證件重新調整：只有正面時，更新後不會自己打開相機，反面沿用新的濾鏡', async ({ page }) => {
    watchPage(page);
    await openApp(page);
    await page.click('#btnCardMode');
    await capture(page, '#cardCameraBtn', CARD);
    await Promise.all([page.waitForEvent('filechooser'), finishSide(page)]);
    await editSide(page, '正面');
    await pickFilter(page, 'grayscale');
    let opened = false;
    page.on('filechooser', () => { opened = true; });
    await finishSide(page);
    await expect(page.locator('#cardModeHint')).toContainText('第 2 步');
    await page.waitForTimeout(300);
    expect(opened).toBe(false);
    await capture(page, '#cardCameraBtn', BACK);
    await expect(page.locator('#resultTitle')).toHaveText('調整 · 證件反面');
    await expect(filter(page)).toHaveText('黑白');
    await finishSide(page);
    await expect(page.locator('.card-side.is-filled')).toHaveCount(2);
});

test('證件重拍：放棄時原本的還在，遮蓋過的會提醒；重新打開後只能重拍', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await page.click('#btnCardMode');
    await capture(page, '#cardGalleryBtn', CARD);
    await page.click('#redactBtn');
    await dragOnMarkup(page, [0.1, 0.6], [0.4, 0.9]);
    await applyMarkup(page);
    await finishSide(page);
    await capture(page, '#cardGalleryBtn', BACK);
    await finishSide(page);
    const before = await getSides(page);

    // 重拍到一半離開，之後不會記錯是哪一面
    const retake = async (name, note) => {
        await view(page, name);
        await page.click('#retakePageBtn');
        await expect(page.locator('#choiceMessage')).toContainText(note);
        await clearStatus(page);
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#choiceDialog').getByRole('button', { name: '從相簿選' }).click()]);
        expect(chooser.isMultiple()).toBe(false);
        await chooser.setFiles(await upload(page, { ...CARD, text: 'NEW 678' }));
        await ready(page);
    };
    await retake('正面', '原本的遮蓋和浮水印要重新加上');
    await page.goBack();
    await expect(page.locator('#cardExport')).toBeVisible();
    expect(JSON.stringify(await getSides(page)) === JSON.stringify(before)).toBe(true);

    await retake('正面', '重拍正面');
    await crop(page);
    await expect(page.locator('#resultMarkupInfo')).toContainText('遮蓋和浮水印已經清除');
    await finishSide(page);
    const after = await getSides(page);
    expect(after[0] !== before[0]).toBe(true);
    expect(after[1] === before[1]).toBe(true);
    await expectDraft(page, { entries: 3, pages: 2 }, CARD_DRAFT);

    await page.waitForTimeout(300);
    await page.reload();
    await answer(page, '繼續上次的證件');
    await waitForEngine(page);
    await view(page, '反面');
    await expect(page.locator('#retakePageBtn')).toBeVisible();
    await expect(page.locator('#editPageBtn')).toBeHidden(); // 原本的照片沒有暫存
    await page.click('#resultViewerClose');
    await retake('反面', '如果原本有遮蓋或浮水印');
    await crop(page);
    await finishSide(page);
    await view(page, '反面');
    await expect(page.locator('#editPageBtn')).toBeVisible(); // 重拍後就可以調整了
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
        await view(page, '反面');
        for (const id of ['#retakePageBtn', '#editPageBtn']) await expect(page.locator(id)).toBeInViewport({ ratio: 1 });
        await page.click('#editPageBtn');
        await expect(page.locator('#cancelEditBtn')).toBeVisible();
        await check('重新調整');
    });
}
