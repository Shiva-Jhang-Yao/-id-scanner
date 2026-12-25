import { test, expect } from '@playwright/test';
import { CARD, createPhoto, dragOnMarkup, loadPhoto, openApp, scan, tapPhoto, toExport, watchPage } from './helpers.js';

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

    await toExport(page);
    await page.goBack();
    await expect(page.locator('#resultCard')).toBeVisible();
    await page.goBack();
    await expect(page.locator('#editorCard')).toBeVisible();
    await page.goBack();
    await expect(page.locator('#uploadCard')).toBeVisible();
    expect(errors).toEqual([]);
});

test('換照片：調整過角點時先確認', async ({ page }) => {
    await openApp(page);
    await loadPhoto(page, await createPhoto(page, CARD));
    await tapPhoto(page, CARD.quad[0], CARD);
    await page.click('#btnRight');
    page.once('dialog', dialog => dialog.dismiss());
    await page.click('#btnRetake');
    await expect(page.locator('#editorCard')).toBeVisible();
    page.once('dialog', dialog => dialog.accept());
    await page.click('#btnRetake');
    await expect(page.locator('#uploadCard')).toBeVisible();
});

test('版面：手機橫放時，遮蓋畫面的按鈕和圖片都看得到', async ({ page }) => {
    await page.setViewportSize({ width: 740, height: 340 });
    await openApp(page);
    await scan(page);
    for (const button of ['#redactBtn', '#watermarkBtn']) {
        await page.click(button);
        await expect(page.locator('#markupPanel')).toBeVisible();
        for (const id of ['#markupCancel', '#markupApply', '#markupStage']) {
            await expect(page.locator(id)).toBeInViewport({ ratio: 1 });
        }
        expect((await page.locator('#markupStage').boundingBox()).height).toBeGreaterThan(300);
        await page.click('#markupCancel');
    }
});

test('安全：瀏覽器會擋下對其他網站的連線', async ({ page }) => {
    await openApp(page);
    const blocked = await page.evaluate(async () => {
        const violations = [];
        document.addEventListener('securitypolicyviolation', e => violations.push(e.effectiveDirective));
        await fetch('https://example.com/').catch(() => {});
        await new Promise((resolve) => {
            const image = new Image();
            image.onload = image.onerror = resolve;
            image.src = 'https://example.com/a.png';
        });
        return violations;
    });
    expect(blocked).toEqual(['connect-src', 'img-src']);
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
