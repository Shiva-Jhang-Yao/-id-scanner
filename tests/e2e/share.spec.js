import { test, expect } from '@playwright/test';
import { answerDialog, DATE, openApp, scan, toExport, watchPage } from './helpers.js';

// 模擬瀏覽器的分享功能。refuse：拒絕分享的檔案類型；active：離使用者點按是否還很近
async function mockShare(page, { refuse = '', active = true } = {}) {
    await page.addInitScript(({ refuse, active }) => {
        window.shared = [];
        window.shareMock = { active };
        navigator.canShare = () => true;
        Object.defineProperty(navigator, 'userActivation', { value: { get isActive() { return window.shareMock.active; } } });
        navigator.share = async ({ files: [file] }) => {
            if (!window.shareMock.active || (refuse && file.type === refuse)) {
                throw new DOMException('Permission denied', 'NotAllowedError');
            }
            window.shared.push(file.name);
        };
    }, { refuse, active });
}

test('分享：成功時使用自訂檔名', async ({ page }) => {
    await mockShare(page);
    await openApp(page);
    await scan(page);
    await toExport(page);
    await page.click('[data-format="pdf"]');
    await page.fill('#resultFileName', '身分證');
    await page.click('#shareBtn');
    await expect.poll(() => page.evaluate(() => window.shared)).toEqual([`身分證_${DATE}.pdf`]);
});

test('分享：瀏覽器不允許 PDF 時改為下載，並記住結果', async ({ page }) => {
    await mockShare(page, { refuse: 'application/pdf' });
    const { dialogs } = watchPage(page);
    await openApp(page);
    await scan(page);
    await toExport(page);
    await page.click('[data-format="pdf"]');
    const [file] = await Promise.all([page.waitForEvent('download'), page.click('#shareBtn')]);
    expect(file.suggestedFilename()).toBe(`掃描_${DATE}.pdf`);
    await answerDialog(page, '已改為下載', '知道了');
    await expect(page.locator('#shareBtn')).toBeHidden();
    await page.click('[data-format="jpg"]');
    await expect(page.locator('#shareBtn')).toBeVisible();
    await page.click('[data-format="pdf"]');
    expect(dialogs).toEqual([]);

    await page.reload();
    await expect(page.locator('#shareBtn')).toHaveClass(/is-hidden/);
});

test('分享：檔案準備太久時，在視窗裡按分享就能分享', async ({ page }) => {
    await mockShare(page, { active: false });
    watchPage(page);
    await openApp(page);
    await scan(page);
    await toExport(page);
    await page.click('[data-format="pdf"]');
    await page.click('#shareBtn');
    await expect(page.locator('#choiceMessage')).toHaveText('檔案準備好了。');
    await page.evaluate(() => { window.shareMock.active = true; });
    await answerDialog(page, '檔案準備好了', '分享');
    await expect.poll(() => page.evaluate(() => window.shared.length)).toBe(1);
});
