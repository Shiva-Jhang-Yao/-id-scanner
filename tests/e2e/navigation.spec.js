import { test, expect } from '@playwright/test';
import { dragOnMarkup, openApp, scan, watchPage } from './helpers.js';

test('返回鍵：一層一層退回，不會直接離開 App', async ({ page }) => {
    const { dialogs, errors } = watchPage(page);
    await openApp(page);
    await scan(page);

    await page.click('#redactBtn');
    await dragOnMarkup(page, [0.2, 0.2], [0.5, 0.5]);
    await page.goBack();
    await expect(page.locator('#markupPanel')).toBeHidden();
    expect(dialogs.join()).toContain('放棄');
    await expect(page.locator('#resultCard')).toBeVisible();

    await page.goBack();
    await expect(page.locator('#editorCard')).toBeVisible();
    await page.goBack();
    await expect(page.locator('#uploadCard')).toBeVisible();
    expect(errors).toEqual([]);
});

for (const width of [320, 390]) {
    test(`版面：${width}px 寬的手機不會左右捲動`, async ({ page }) => {
        await page.setViewportSize({ width, height: 700 });
        await openApp(page);
        const overflow = () => page.evaluate(() => {
            const inputs = [...document.querySelectorAll('button, input, select')].filter(el => el.offsetParent);
            return document.documentElement.scrollWidth > window.innerWidth
                || inputs.some(el => el.getBoundingClientRect().right > window.innerWidth + 1);
        });
        expect(await overflow()).toBe(false);
        await scan(page);
        expect(await overflow()).toBe(false);
        await page.click('#watermarkBtn');
        await expect(page.locator('#watermarkText')).toBeVisible();
        expect(await page.evaluate(() => [...document.querySelectorAll('#markupPanel button, #markupPanel input')]
            .filter(el => el.offsetParent && el.getBoundingClientRect().right > window.innerWidth + 1).map(el => el.id))).toEqual([]);
    });
}
