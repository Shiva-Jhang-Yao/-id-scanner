import { test, expect } from '@playwright/test';
import {
    addPage, answerDialog, applyMarkup, CARD, createPhoto, crop, download, dragOnMarkup, expectDraft, findLayoutProblems,
    openApp, photoToScreen, readRegion, resultSrc, scan, toExport, waitForEngine, watchPage
} from './helpers.js';

const NOTE = { width: 1600, height: 1200, quad: [[300, 200], [1300, 200], [1300, 1000], [300, 1000]], text: 'PAGE 2' };
const thumb = (page, number) => page.locator('.pdf-page-image').nth(number - 1);
const getPages = page => page.locator('.pdf-page-image').evaluateAll(images => images.map(image => image.src));
const filter = page => page.locator('#filterPresets [aria-pressed="true"]');

async function pickFilter(page, name) {
    const before = await resultSrc(page);
    await page.click(`[data-filter="${name}"]`);
    await expect.poll(async () => await resultSrc(page) !== before).toBe(true);
    await expect(page.locator('#resultCard')).not.toHaveClass(/is-busy/);
}

async function editPage(page, number) {
    await thumb(page, number).click();
    await page.click('#editPageBtn');
    await expect(page.locator('#resultCard')).toBeVisible();
    await expect(page.locator('#resultTitle')).toHaveText(`調整 · 第 ${number} 頁`);
}

// 在放大檢視按「重拍」，選好照片後等分析完成
async function retake(page, photo, message, source = '📸 拍照') {
    const buffer = await createPhoto(page, photo);
    await page.click('#retakePageBtn');
    await expect(page.locator('#choiceMessage')).toContainText(message);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: source }).click()]);
    expect(chooser.isMultiple()).toBe(false);
    await page.evaluate(() => { document.getElementById('imageAnalysisTitle').textContent = ''; });
    await chooser.setFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer });
    await expect(page.locator('#imageAnalysisTitle')).toHaveText('分析完成', { timeout: 40_000 });
}

test('重拍：更新後只換那一頁，位置和濾鏡不變；取消時維持原樣', async ({ page }) => {
    const { dialogs, errors } = watchPage(page);
    await openApp(page);
    await scan(page);
    await pickFilter(page, 'binarize');
    await page.click('#redactBtn');
    await dragOnMarkup(page, [0.2, 0.2], [0.6, 0.4]);
    await applyMarkup(page);
    await addPage(page);
    await scan(page, NOTE);
    await pickFilter(page, 'grayscale');
    await page.click('#quickAddBtn');
    await page.click('#pdfBadgeToggle');
    const before = await getPages(page);

    // 不想重拍了：關掉視窗、裁切時取消、調整後放棄，頁面都不變
    await thumb(page, 1).click();
    await page.click('#retakePageBtn');
    await answerDialog(page, '重拍第 1 頁', '取消');
    await expect(page.locator('#resultViewer')).toBeVisible();
    await retake(page, NOTE, '原本的遮蓋和浮水印要重新加上');
    await expect(page.locator('#queueText')).toContainText('第 1 頁');
    await expect(page.locator('#btnSkipPhoto')).toBeHidden();
    await page.click('#btnRetake');
    await expect(page.locator('#pdfPreviewModal')).toBeVisible();
    expect(JSON.stringify(await getPages(page)) === JSON.stringify(before)).toBe(true);

    await thumb(page, 1).click();
    await retake(page, NOTE, '重拍第 1 頁', '🖼️ 從相簿選');
    await crop(page);
    await expect(filter(page)).toHaveText('文件');
    await expect(page.locator('#resultMarkupInfo')).toContainText('遮蓋和浮水印已經清除');
    await page.goBack();
    await answerDialog(page, '還沒更新', '繼續編輯');
    await page.click('#quickAddBtn');
    await expect(page.locator('#pdfPreviewModal')).toBeVisible();
    const after = await getPages(page);
    expect(after.length).toBe(2);
    expect(after[0] !== before[0]).toBe(true);
    expect(after[1] === before[1]).toBe(true);
    await expectDraft(page, { entries: 3, pages: 2 });

    // 之後掃描的下一頁還是沿用最後一頁的濾鏡，而且是新的一頁
    await page.click('#btnClosePreview');
    await scan(page);
    await expect(filter(page)).toHaveText('黑白');
    await expect(page.locator('#quickAddBtn')).toHaveText('加入第 3 頁');
    expect(dialogs).toEqual([]);
    expect(errors).toEqual([]);
});

test('重拍：照片讀不到時回到預覽，原本的頁面還在', async ({ page }) => {
    watchPage(page);
    await openApp(page);
    await scan(page);
    await addPage(page);
    await page.click('#pdfBadgeToggle');
    const before = await getPages(page);
    await thumb(page, 1).click();
    await page.click('#retakePageBtn');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: '從相簿選' }).click()]);
    await chooser.setFiles({ name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('不是圖片') });
    await answerDialog(page, '無法讀取', '知道了');
    await expect(page.locator('#pdfPreviewModal')).toBeVisible();
    expect(JSON.stringify(await getPages(page)) === JSON.stringify(before)).toBe(true);
});

test('在多頁預覽加頁：匯出過也接在同一份後面，做完回到預覽', async ({ page }) => {
    const { dialogs, errors } = watchPage(page);
    await openApp(page);
    await scan(page);
    await addPage(page, '租約');
    await page.click('#pdfBadgeToggle');
    await download(page, () => page.click('#btnPreviewExportPdf'));
    const buffer = await createPhoto(page, NOTE);

    // 選到一半取消：下次從首頁掃描時還是要問是不是同一份
    await page.click('#addPageBtn');
    await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: '從相簿選' }).click()]);
    await page.click('#btnClosePreview');
    await page.click('#btnGallery');
    await answerDialog(page, '接下來這張是？', '取消');

    await page.click('#pdfBadgeToggle');
    await page.click('#addPageBtn');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: '從相簿選' }).click()]);
    expect(chooser.isMultiple()).toBe(true);
    await page.evaluate(() => { document.getElementById('imageAnalysisTitle').textContent = ''; });
    await chooser.setFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer });
    await expect(page.locator('#imageAnalysisTitle')).toHaveText('分析完成', { timeout: 40_000 });
    await crop(page);
    await expect(page.locator('#quickAddBtn')).toHaveText('加入第 2 頁');
    await page.click('#quickAddBtn');
    await expect(page.locator('#choiceDialog')).toBeHidden();
    await expect(page.locator('#pdfPreviewModal')).toBeVisible();
    expect((await getPages(page)).length).toBe(2);
    await expect(page.locator('#pagesFileName')).toHaveValue('租約');
    expect(dialogs).toEqual([]);
    expect(errors).toEqual([]);
});

test('多頁預覽：點縮圖先看整頁，再點一下放大，返回鍵一層一層關', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await scan(page);
    await addPage(page);
    await page.click('#pdfBadgeToggle');
    await thumb(page, 1).click();
    const viewer = page.locator('#resultViewer'), image = page.locator('#resultViewerImage');
    await expect(page.locator('#pageViewerText')).toHaveText('1／1 頁');
    await expect(image).toHaveClass('is-fit');
    const fit = await image.boundingBox();
    const { width, height } = page.viewportSize();
    expect(fit.x).toBeGreaterThanOrEqual(0);
    expect(fit.x + fit.width).toBeLessThanOrEqual(width + 1);
    expect(fit.y + fit.height).toBeLessThanOrEqual(height - 70); // 不會被下面的按鈕擋住
    await image.click();
    await expect(image).not.toHaveClass('is-fit');
    expect((await image.boundingBox()).width / fit.width).toBeCloseTo(2.5, 1);
    await image.click();
    await expect(image).toHaveClass('is-fit');

    await page.goBack();
    await expect(viewer).toBeHidden();
    await expect(page.locator('#pdfPreviewModal')).toBeVisible();
    await thumb(page, 1).focus();
    await page.keyboard.press('Enter'); // 鍵盤也能打開
    await expect(viewer).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(viewer).toBeHidden();
    await page.goBack();
    await expect(page.locator('#pdfPreviewModal')).toBeHidden();
    await expect(page.locator('#uploadCard')).toBeVisible();
    expect(errors).toEqual([]);
});

test('重新調整：設定都還在，取消時維持原樣，更新後只換那一頁', async ({ page }) => {
    const { dialogs, errors } = watchPage(page);
    await openApp(page);
    await scan(page);
    await pickFilter(page, 'binarize');
    await page.click('#rotateResultBtn');
    await expect(page.locator('#resultResolution')).toHaveText(/^(\d+) x (\d+)/);
    await page.click('#redactBtn');
    await dragOnMarkup(page, [0.2, 0.2], [0.6, 0.4]);
    await applyMarkup(page);
    await addPage(page);
    await scan(page, NOTE);
    await pickFilter(page, 'grayscale');
    await page.click('#quickAddBtn');
    await page.click('#pdfBadgeToggle');
    const before = await getPages(page);

    // 沒有修改就返回：不用確認，直接回到預覽
    for (const leave of [() => page.click('#cancelEditBtn'), () => page.goBack()]) {
        await editPage(page, 1);
        expect(await resultSrc(page) === before[0]).toBe(true);
        await expect(filter(page)).toHaveText('文件');
        await expect(page.locator('#resultMarkupInfo')).toContainText('已遮蓋 1 處');
        await expect(page.locator('#toExportBtn')).toBeHidden();
        await leave();
        await expect(page.locator('#pdfPreviewModal')).toBeVisible();
    }
    expect(dialogs).toEqual([]);

    // 改了又放棄
    await editPage(page, 1);
    await pickFilter(page, 'none');
    await page.click('#cancelEditBtn');
    await answerDialog(page, '還沒更新', '繼續編輯');
    await expect(page.locator('#resultCard')).toBeVisible();
    await page.goBack();
    await answerDialog(page, '還沒更新', '放棄修改');
    await expect(page.locator('#pdfPreviewModal')).toBeVisible();
    expect(JSON.stringify(await getPages(page)) === JSON.stringify(before)).toBe(true);

    // 換濾鏡再更新：遮蓋和方向都保留
    await editPage(page, 1);
    await pickFilter(page, 'none');
    await expect(page.locator('#resultMarkupInfo')).toContainText('已遮蓋 1 處');
    await page.click('#quickAddBtn');
    await expect(page.locator('#pdfPreviewModal')).toBeVisible();
    const after = await getPages(page);
    expect(after.length).toBe(2);
    expect(after[0] !== before[0]).toBe(true);
    expect(after[1] === before[1]).toBe(true);
    const hidden = await readRegion(page, after[0], [0.25, 0.25, 0.55, 0.35]);
    expect(hidden.max).toBeLessThan(12);
    expect(hidden.height).toBeGreaterThan(hidden.width); // 還是直的
    await expectDraft(page, { entries: 3, pages: 2 });

    // 更新過的還能再改；下一頁沿用的是最後一頁的濾鏡
    await editPage(page, 1);
    await expect(filter(page)).toHaveText('原色');
    await page.click('#cancelEditBtn');
    await page.click('#btnClosePreview');
    await scan(page);
    await expect(filter(page)).toHaveText('黑白');
    await expect(page.locator('#quickAddBtn')).toHaveText('加入第 3 頁');
    expect(errors).toEqual([]);
});

test('重新調整：可以重新裁切，角點停在上次的位置；匯出過的要重新匯出', async ({ page }) => {
    const { dialogs, errors } = watchPage(page);
    await openApp(page);
    await page.evaluate(() => { document.getElementById('aspectRatio').value = '0'; });
    await scan(page);
    await addPage(page);
    await page.click('#pdfBadgeToggle');
    const [before] = await getPages(page);
    await download(page, () => page.click('#btnPreviewExportPdf'));
    await editPage(page, 1);
    await page.click('#reeditBtn');
    await expect(page.locator('#queueText')).toContainText('第 1 頁');
    await expect(page.locator('#btnSkipPhoto')).toBeHidden();
    await expect(page.locator('#btnRetake')).toHaveText('取消');

    // 右下角往內拉，結果會比較小
    const [, , corner] = CARD.quad;
    await page.mouse.move(...await photoToScreen(page, corner));
    await page.mouse.down();
    await page.mouse.move(...await photoToScreen(page, [1000, 700]), { steps: 6 });
    await page.mouse.up();
    await crop(page);
    await page.click('#quickAddBtn');
    await expect(page.locator('#pdfPreviewModal')).toBeVisible();
    const [after] = await getPages(page);
    expect(after !== before).toBe(true);
    await expectDraft(page, { entries: 2, pages: 1 }); // 內容變了，又是還沒匯出
    await page.click('#btnClosePreview');
    await scan(page);
    await page.click('#quickAddBtn');
    await expect(page.locator('#pdfPageCount')).toHaveText('2');
    await expect(page.locator('#choiceDialog')).toBeHidden(); // 還是同一份，不用再問
    expect(dialogs).toEqual([]);
    expect(errors).toEqual([]);
});

test('重新調整：另一張還沒保存時先確認；重新打開後的頁面只能放大', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await scan(page);
    await addPage(page);
    await scan(page, NOTE);
    await toExport(page);
    await page.click('#pdfBadgeToggle');
    await thumb(page, 1).click();
    await page.click('#editPageBtn');
    await answerDialog(page, '目前這張還沒儲存', '放棄目前這張');
    await expect(page.locator('#resultTitle')).toHaveText('調整 · 第 1 頁');
    await page.click('#cancelEditBtn');
    await expectDraft(page, { entries: 2, pages: 1 }); // 只存頁面，不存原本的照片

    await page.reload();
    await page.locator('#choiceDialog').getByRole('button', { name: '繼續上次的 1 頁' }).click();
    await waitForEngine(page);
    await page.click('#pdfBadgeToggle');
    await thumb(page, 1).click();
    await expect(page.locator('#editPageBtn')).toBeHidden(); // 沒有原本的照片
    await retake(page, CARD, '如果原本有遮蓋或浮水印');
    await crop(page);
    await page.click('#quickAddBtn');
    await thumb(page, 1).click();
    await expect(page.locator('#editPageBtn')).toBeVisible(); // 重拍後就可以調整了
    expect(errors).toEqual([]);
});

test('重新調整：相簿的照片還沒處理完時，不會弄丟後面的照片', async ({ page }) => {
    watchPage(page);
    await openApp(page);
    await scan(page);
    await addPage(page);
    const photo = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 800;
        canvas.height = 600;
        canvas.getContext('2d').fillRect(0, 0, 800, 600);
        return canvas.toDataURL('image/jpeg').split(',')[1];
    });
    const file = name => ({ name, mimeType: 'image/jpeg', buffer: Buffer.from(photo, 'base64') });
    await page.setInputFiles('#galleryInput', [file('a.jpg'), file('b.jpg')]);
    await expect(page.locator('#imageAnalysisTitle')).toHaveText('分析完成', { timeout: 40_000 });
    await crop(page);
    await toExport(page);
    await page.click('#pdfBadgeToggle');
    await thumb(page, 1).click();
    await page.click('#editPageBtn');
    await answerDialog(page, '還有 1 張', '知道了');
    await page.click('#resultViewerClose');
    await page.click('#btnClosePreview');
    await expect(page.locator('#exportTitle')).toContainText('第 1／2 張');
});

for (const [width, height] of [[320, 568], [390, 664], [740, 340]]) {
    test(`重新調整：${width}×${height} 不用捲動`, async ({ page }) => {
        watchPage(page);
        await page.setViewportSize({ width, height });
        await openApp(page);
        await scan(page);
        await addPage(page);
        await page.click('#pdfBadgeToggle');
        await thumb(page, 1).click();
        await expect(page.locator('#editPageBtn')).toBeInViewport({ ratio: 1 });
        await expect(page.locator('#retakePageBtn')).toBeInViewport({ ratio: 1 });
        await page.click('#editPageBtn');
        await expect(page.locator('#cancelEditBtn')).toBeVisible();
        expect(await findLayoutProblems(page)).toEqual([]);
        await page.click('#reeditBtn');
        await expect(page.locator('#editorCard')).toBeVisible();
        expect(await findLayoutProblems(page)).toEqual([]);
    });
}
