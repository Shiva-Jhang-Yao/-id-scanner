import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import {
    addPage, answerDialog, applyMarkup, crop, download, dragOnMarkup, openApp, readRegion, resultSrc, saveAs, scan,
    watchPage
} from './helpers.js';

const BOX = [[0.3, 0.3], [0.7, 0.7]];
const INSIDE_BOX = [0.32, 0.33, 0.68, 0.67];

test.beforeEach(async ({ page }) => {
    await openApp(page);
    await scan(page);
});

test('遮蓋：下載的 JPG 裡遮蓋處是全黑', async ({ page }) => {
    const original = await resultSrc(page);
    expect((await readRegion(page, original, INSIDE_BOX)).max).toBeGreaterThan(200);
    await page.click('#redactBtn');
    await dragOnMarkup(page, ...BOX);
    await applyMarkup(page);
    await expect(page.locator('#resultMarkupInfo')).toContainText('已遮蓋 1 處');

    const file = await download(page, () => saveAs(page, 'jpg'));
    const src = `data:image/jpeg;base64,${(await readFile(await file.path())).toString('base64')}`;
    expect((await readRegion(page, src, INSIDE_BOX)).max).toBeLessThanOrEqual(8);
    expect((await readRegion(page, src, [0.05, 0.75, 0.25, 0.95])).max).toBeGreaterThan(200);
});

test('遮蓋：浮水印不會讓遮蓋處透出內容', async ({ page }) => {
    await page.click('#watermarkBtn');
    await page.fill('#watermarkText', '僅供測試使用');
    await page.click('#markupTabRedact');
    await dragOnMarkup(page, ...BOX);
    await applyMarkup(page);
    const src = await resultSrc(page);
    expect((await readRegion(page, src, INSIDE_BOX)).max).toBeLessThanOrEqual(8);
    expect((await readRegion(page, src, [0.02, 0.72, 0.98, 0.98])).min).toBeLessThan(215); // 空白處有浮水印
    await expect(page.locator('#resultMarkupInfo')).toContainText('僅供測試使用');
});

test('遮蓋：全部清除後與原本的檔案完全相同', async ({ page }) => {
    const original = await resultSrc(page);
    await page.click('#redactBtn');
    await dragOnMarkup(page, ...BOX);
    await applyMarkup(page);
    await page.click('#redactBtn');
    await page.click('#markupClear');
    await applyMarkup(page);
    expect(await resultSrc(page) === original).toBe(true);
    await expect(page.locator('#resultMarkupInfo')).toBeHidden();
});

test('遮蓋：復原與刪除', async ({ page }) => {
    await page.click('#redactBtn');
    await expect(page.locator('#markupUndo')).toBeDisabled();
    await dragOnMarkup(page, ...BOX);
    await page.click('#markupDelete');
    await expect(page.locator('#markupClear')).toBeDisabled();
    await page.click('#markupUndo');
    await expect(page.locator('#markupClear')).toBeEnabled();
});

test('遮蓋：重新裁切後會提醒已經清除', async ({ page }) => {
    await page.click('#redactBtn');
    await dragOnMarkup(page, ...BOX);
    await applyMarkup(page);
    await page.click('#reeditBtn');
    await crop(page);
    await expect(page.locator('#resultMarkupInfo')).toContainText('已經清除');
});

test('遮蓋：取消前先確認，而且不影響結果', async ({ page }) => {
    watchPage(page);
    const original = await resultSrc(page);
    await page.click('#redactBtn');
    await dragOnMarkup(page, ...BOX);
    await page.click('#markupCancel');
    await answerDialog(page, '還沒套用', '繼續編輯');
    await expect(page.locator('#markupPanel')).toBeVisible();
    await page.click('#markupCancel');
    await answerDialog(page, '還沒套用', '放棄修改');
    await expect(page.locator('#markupPanel')).toBeHidden();
    expect(await resultSrc(page) === original).toBe(true);
});

test('浮水印：下一張沿用上次的文字，但不會自動套用', async ({ page }) => {
    await page.click('#watermarkBtn');
    await page.click('[data-purpose="租屋"]');
    await applyMarkup(page);
    await addPage(page);
    await scan(page);
    await expect(page.locator('#resultMarkupInfo')).toBeHidden();
    await page.click('#watermarkBtn');
    await expect(page.locator('#watermarkText')).toHaveValue('僅供租屋使用');
});
