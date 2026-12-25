import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { applyMarkup, CARD, createPhoto, crop, DATE, download, dragOnMarkup, openApp, readRegion, resultSrc, scan, watchPage } from './helpers.js';

const BACK = { ...CARD, paper: '#c8d8f0', text: 'BACK' };
const upload = async (page, photo) => ({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: photo ? await createPhoto(page, photo) : Buffer.from('不是圖片') });
const ready = page => page.waitForFunction(() => document.getElementById('editorCard').style.display === 'block'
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
    await expect(page.locator('#queueText')).toHaveText('🪪 證件正面');
    await expect(page.locator('#shareBtn, #saveBtn, #addToPdfBtn, #resultFileName').first()).toBeHidden();
    await expect(page.locator('#saveBtn')).toBeHidden();
    await expect(page.locator('#cardSideDoneBtn')).toHaveText('✓ 正面完成，接著掃反面');
    const front = await resultSrc(page);

    await capture(page, '#cardSideDoneBtn', BACK); // 不用再按一次，相機直接打開
    await expect(page.locator('#queueText')).toHaveText('🪪 證件反面');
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
    expect(dialogs.join()).toContain('還沒儲存'); // 對調後還沒匯出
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
    const { dialogs } = watchPage(page);
    await openApp(page);
    await page.click('#btnCardMode');
    await page.setInputFiles('#galleryInput', [await upload(page, null), await upload(page, BACK)]);
    await expect.poll(() => dialogs.join()).toContain('正面無法讀取');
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
    await page.fill('#resultFileName', '合約');
    await page.click('#addToPdfBtn');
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
    expect(dialogs).toEqual([]);
    await page.goBack();
    await expect(page.locator('#uploadCard')).toBeVisible();
    expect(dialogs.join()).toContain('還沒儲存');

    await expect(page.locator('#pdfPageCount')).toHaveText('1');
    await page.click('#pdfBadgeToggle');
    await expect(page.locator('#pagesFileName')).toHaveValue('合約');
    await page.click('#btnClosePreview');
    await scan(page);
    await expect(page.locator('#saveBtn')).toBeVisible(); // 回到一般模式
    await expect(page.locator('#cardSideDoneBtn')).toBeHidden();
    expect(errors).toEqual([]);
});

for (const [width, height] of [[320, 568], [390, 664], [740, 340]]) {
    test(`版面：${width} × ${height} 的證件模式按鈕都夠大，沒有超出畫面`, async ({ page }) => {
        await page.addInitScript(() => { navigator.canShare = () => true; });
        await page.setViewportSize({ width, height });
        await openApp(page);
        const check = async (card) => {
            expect(await page.evaluate(card => [...document.querySelectorAll(`${card} button`)].filter(el => el.offsetParent).filter((el) => {
                const { width, height, left, right } = el.getBoundingClientRect();
                return width < 44 || height < 44 || left < 0 || right > innerWidth || el.scrollWidth > el.clientWidth + 1;
            }).map(el => el.id || el.textContent), card)).toEqual([]);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        };
        await check('#uploadCard');
        await page.click('#btnCardMode');
        await check('#cardModeCard');
        await capture(page, '#cardGalleryBtn', CARD);
        await check('#resultCard');
        await expect(page.locator('#cardSideDoneBtn')).toBeInViewport({ ratio: 1 });
        await finishSide(page);
        await check('#cardModeCard');
        await capture(page, '#cardGalleryBtn', BACK);
        await finishSide(page);
        await check('#cardModeCard');
        for (const id of ['#cardShareBtn', '#cardSaveBtn']) await expect(page.locator(id)).toBeInViewport({ ratio: 1 }); // 不用捲動就能匯出
    });
}
