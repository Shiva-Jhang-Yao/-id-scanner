import { test, expect } from '@playwright/test';
import { createPhoto, crop, findLayoutProblems, openApp, toExport, watchPage } from './helpers.js';

// 長寬比不同的照片，從裁切結果就看得出是哪一張
const SIZES = { a: [1000, 631], b: [1000, 500], c: [800, 800] };

test.beforeEach(({ page }) => openApp(page));

async function selectPhotos(page, names) {
    await page.evaluate(() => { document.getElementById('aspectRatio').value = '0'; }); // 自由比例；首頁上看不到這個選單
    const files = [];
    for (const name of names) {
        const [w, h] = SIZES[name] || [];
        files.push({
            name: `${name}.jpg`,
            mimeType: 'image/jpeg',
            buffer: w ? await createPhoto(page, { width: 1600, height: 1200, quad: [[300, 200], [300 + w, 200], [300 + w, 200 + h], [300, 200 + h]] })
                : Buffer.from('不是圖片')
        });
    }
    await page.setInputFiles('#galleryInput', files);
}

async function waitForPhoto(page, position) {
    await expect(page.locator('#queueText')).toContainText(position);
    await expect(page.locator('#editorCard')).toBeVisible();
    await expect(page.locator('#imageAnalysisTitle')).toHaveText('分析完成', { timeout: 40_000 });
}

const resultRatio = page => page.locator('#resultImage').evaluate(async (image) => {
    await image.decode();
    return image.naturalWidth / image.naturalHeight;
});
const ratio = name => SIZES[name][0] / SIZES[name][1];

test('相簿多選：一張接一張處理，全部完成後顯示多頁預覽', async ({ page }) => {
    const { errors } = watchPage(page);
    await selectPhotos(page, ['a', 'b', 'c']);
    await waitForPhoto(page, '第 1／3 張');
    await crop(page);
    expect(await resultRatio(page)).toBeCloseTo(ratio('a'), 1);
    await expect(page.locator('#btnSkipPhoto')).toBeHidden();
    await expect(page.locator('#resultTitle')).toHaveText('調整 · 第 1／3 張');
    await expect(page.locator('#quickAddBtn')).toHaveText('加入，接著下一張');
    await page.click('[data-filter="grayscale"]');
    await expect(page.locator('#resultCard')).not.toHaveClass(/is-busy/);
    await page.click('#quickAddBtn');

    await waitForPhoto(page, '第 2／3 張');
    await page.click('#btnSkipPhoto');
    await waitForPhoto(page, '第 3／3 張');
    await crop(page);
    expect(await resultRatio(page)).toBeCloseTo(ratio('c'), 1);
    await expect(page.locator('#quickAddBtn')).toHaveText('加入第 2 頁');
    await expect(page.locator('#filterPresets [aria-pressed="true"]')).toHaveText('黑白'); // 沿用第 1 張的濾鏡
    await page.click('#quickAddBtn');

    await expect(page.locator('#pdfPreviewModal')).toBeVisible();
    await expect(page.locator('#pdfPreviewGallery img')).toHaveCount(2);
    await expect(page.locator('#queueBar')).toBeHidden();
    // 返回鍵只關掉預覽，沒有多餘的瀏覽紀錄
    await page.goBack();
    await expect(page.locator('#pdfPreviewModal')).toBeHidden();
    await expect(page.locator('#uploadCard')).toBeVisible();
    expect(errors).toEqual([]);
});

test('相簿多選：手機橫放時，裁切畫面不用捲動', async ({ page }) => {
    await page.setViewportSize({ width: 740, height: 340 });
    await selectPhotos(page, ['a', 'b']);
    await waitForPhoto(page, '第 1／2 張');
    expect(await findLayoutProblems(page)).toEqual([]);
});

test('相簿多選：讀不到的檔案會說明並略過', async ({ page }) => {
    const { dialogs } = watchPage(page);
    await selectPhotos(page, ['a', '壞檔', 'c', '壞檔']);
    await waitForPhoto(page, '第 1／4 張');
    await page.click('#btnSkipPhoto');
    await waitForPhoto(page, '第 3／4 張');
    await page.click('#btnSkipPhoto');
    await expect(page.locator('#uploadCard')).toBeVisible();
    await expect(page.locator('#btnGallery')).toBeEnabled();
    await expect(page.locator('#queueBar')).toBeHidden();
    await expect.poll(() => dialogs.length).toBe(2);
    expect(dialogs[0]).toContain('第 2／4 張無法讀取');
    expect(dialogs[1]).toContain('第 4／4 張無法讀取');
});

test('相簿多選：還有照片沒處理時，回首頁前先確認', async ({ page }) => {
    await selectPhotos(page, ['a', 'b']);
    await waitForPhoto(page, '第 1／2 張');
    for (const leave of [() => page.click('#btnRetake'), () => page.goBack()]) {
        const asked = page.waitForEvent('dialog').then(async (dialog) => {
            await dialog.dismiss();
            return dialog.message();
        });
        await leave();
        expect(await asked).toContain('還有 1 張');
        await expect(page.locator('#editorCard')).toBeVisible();
    }
    page.once('dialog', dialog => dialog.accept());
    await page.click('#btnRetake');
    await expect(page.locator('#uploadCard')).toBeVisible();
    await expect(page.locator('#queueBar')).toBeHidden();
});

test('相簿多選：還在分析時就略過，不會影響下一張', async ({ page }) => {
    await selectPhotos(page, ['a', 'b', 'c']);
    for (const position of ['第 1／3 張', '第 2／3 張']) {
        await expect(page.locator('#queueText')).toContainText(position);
        await page.click('#btnSkipPhoto');
    }
    await waitForPhoto(page, '第 3／3 張');
    await expect(page.locator('#btnUndo')).toBeDisabled();
    await crop(page);
    expect(await resultRatio(page)).toBeCloseTo(ratio('c'), 1);
});

test('只選一張時和原本一樣', async ({ page }) => {
    await selectPhotos(page, ['a']);
    await expect(page.locator('#imageAnalysisTitle')).toHaveText('分析完成', { timeout: 40_000 });
    await expect(page.locator('#queueBar')).toBeHidden();
    await crop(page);
    await expect(page.locator('#quickAddBtn')).toBeHidden();
    await toExport(page);
    await expect(page.locator('#addToPdfBtn')).toHaveText('加入多頁／證件拼版');
    await page.click('#addToPdfBtn');
    await expect(page.locator('#uploadCard')).toBeVisible();
    await expect(page.locator('#pdfPreviewModal')).toBeHidden();
});
