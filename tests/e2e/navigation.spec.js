import { test, expect } from '@playwright/test';
import {
    answerDialog, CARD, createPhoto, dragOnMarkup, loadPhoto, openApp, scan, tapPhoto, toExport, watchPage
} from './helpers.js';

test('返回鍵：一層一層退回，不會直接離開 App', async ({ page }) => {
    const { dialogs, errors } = watchPage(page);
    await openApp(page);
    await scan(page);

    await page.click('#redactBtn');
    await dragOnMarkup(page, [0.2, 0.2], [0.5, 0.5]);
    await page.goBack();
    await answerDialog(page, '還沒套用', '放棄修改');
    await expect(page.locator('#markupPanel')).toBeHidden();
    await expect(page.locator('#resultCard')).toBeVisible();

    await toExport(page);
    await page.goBack();
    await expect(page.locator('#resultCard')).toBeVisible();
    await page.goBack();
    await expect(page.locator('#editorCard')).toBeVisible();
    await page.goBack();
    await expect(page.locator('#uploadCard')).toBeVisible();
    expect(dialogs).toEqual([]);
    expect(errors).toEqual([]);
});

test('確認視窗：返回鍵和 Esc 只關掉視窗，不會離開，也不會弄丟修改', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await scan(page);
    await page.click('#redactBtn');
    await dragOnMarkup(page, [0.2, 0.2], [0.5, 0.5]);
    const dialog = page.locator('#choiceDialog'), panel = page.locator('#markupPanel');
    const main = dialog.getByRole('button').first();
    for (const [open, close] of [
        [() => page.keyboard.press('Escape'), () => page.keyboard.press('Escape')],
        [() => page.goBack(), () => page.goBack()],
        [() => page.goBack(), () => page.keyboard.press('Escape')],
        [() => page.click('#markupCancel'), () => page.goBack()]
    ]) {
        await open();
        await expect(dialog).toBeVisible();
        await expect(main).toHaveText('繼續編輯'); // 主要按鈕是比較安全的那個
        await expect(main).toBeFocused();
        await page.waitForTimeout(200);
        await close();
        await expect(dialog).toBeHidden();
        await page.waitForTimeout(200);
        await expect(panel).toBeVisible();
    }
    await page.click('#markupApply');
    await expect(page.locator('#resultMarkupInfo')).toContainText('已遮蓋 1 處');
    await page.goBack(); // 層數沒有亂掉：接著退一層就是裁切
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
    await page.click('#btnRetake');
    await answerDialog(page, '放棄這張照片', '繼續調整');
    await expect(page.locator('#editorCard')).toBeVisible();
    await page.click('#btnRotate');
    await answerDialog(page, '重新抓邊', '保留我的調整');
    await page.click('#btnRetake');
    await answerDialog(page, '放棄這張照片', '放棄這張');
    await expect(page.locator('#uploadCard')).toBeVisible();
});

test('貼上圖片：還沒保存時先確認，選擇留下就維持原樣', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await scan(page);
    const base64 = (await createPhoto(page, { ...CARD, text: 'PASTED' })).toString('base64');
    const paste = () => page.evaluate((base64) => {
        const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
        const data = new DataTransfer();
        data.items.add(new File([bytes], 'pasted.jpg', { type: 'image/jpeg' }));
        window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data }));
    }, base64);
    await paste();
    await paste(); // 視窗打開時不會再問一次
    await answerDialog(page, '還沒儲存、分享或加入多頁', '不要貼上');
    await expect(page.locator('#choiceDialog')).toBeHidden();
    await expect(page.locator('#resultCard')).toBeVisible();
    await paste();
    await answerDialog(page, '還沒儲存、分享或加入多頁', '放棄並貼上');
    await expect(page.locator('#editorCard')).toBeVisible();
    expect(errors).toEqual([]);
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
