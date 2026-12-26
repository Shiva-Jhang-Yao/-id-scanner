import { test, expect } from '@playwright/test';
import { addPage, answerDialog, crop, createPhoto, expectDraft, openApp, scan, toExport, waitForEngine, watchPage } from './helpers.js';

const CARD_DRAFT = 'id-scanner-card';
const card = page => page.locator('#cardModeCard'), home = page => page.locator('#uploadCard');

async function scanFront(page) {
    await page.evaluate(() => { document.getElementById('imageAnalysisTitle').textContent = ''; });
    await page.setInputFiles('#galleryInput', { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: await createPhoto(page) });
    await expect(page.locator('#imageAnalysisTitle')).toHaveText('分析完成', { timeout: 40_000 });
    await crop(page);
    await page.click('#cardSideDoneBtn');
    await expectDraft(page, { entries: 2, pages: 1 }, CARD_DRAFT);
}

// 模擬 App 已經開著時按捷徑
const mockLaunchQueue = page => page.addInitScript(() => {
    Object.defineProperty(window, 'launchQueue', {
        configurable: true,
        value: { setConsumer: (consumer) => { window.launch = url => consumer({ targetURL: new URL(url, window.location.origin).href }); } }
    });
});
const launch = async (page, url) => {
    await page.waitForFunction(() => !!window.launch);
    await page.evaluate(target => window.launch(target), url);
};

test('捷徑：瀏覽器看得懂 manifest，圖示和網址都打得開', async ({ page }) => {
    await page.goto('/');
    const session = await page.context().newCDPSession(page);
    const { errors, data, url } = await session.send('Page.getAppManifest');
    expect(errors).toEqual([]);
    const { shortcuts } = JSON.parse(data);
    expect(shortcuts.map(({ name }) => name)).toEqual(['拍文件', '證件正反面']);
    for (const { url: target, icons: [icon] } of shortcuts) {
        expect((await page.request.get(new URL(target, url).href)).status()).toBe(200);
        const size = await page.evaluate(async (src) => {
            const image = new Image();
            image.src = src;
            await image.decode();
            return `${image.naturalWidth}x${image.naturalHeight}`;
        }, new URL(icon.src, url).href);
        expect(size).toBe(icon.sizes);
    }
});

test('捷徑「證件正反面」：直接進入證件模式，返回鍵回首頁，重新整理後不會再進去', async ({ page }) => {
    const { dialogs, errors } = watchPage(page);
    await openApp(page, '/?action=card&from=test');
    await expect(card(page)).toBeVisible();
    await expect(page.locator('#cardModeHint')).toContainText('第 1 步');
    expect(new URL(page.url()).search).toBe('?from=test');
    await page.goBack();
    await expect(home(page)).toBeVisible();
    await page.reload();
    await waitForEngine(page);
    await expect(home(page)).toBeVisible();
    await expect(card(page)).toBeHidden();
    await openApp(page, '/?action=scan');
    await expect(home(page)).toBeVisible();
    await openApp(page, '/?action=unknown');
    await expect(home(page)).toBeVisible();
    expect(dialogs).toEqual([]);
    expect(errors).toEqual([]);
});

test('捷徑「證件正反面」：先問上次沒完成的，才進入證件模式', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await scan(page);
    await addPage(page);
    await expectDraft(page, { entries: 2, pages: 1 });
    await page.goto('/?action=card');
    await answerDialog(page, '上次有 1 頁', '繼續上次的 1 頁');
    await expect(card(page)).toBeVisible();
    await waitForEngine(page);
    await scanFront(page);

    // 上次的證件還沒匯出：繼續的話，掃好的正面要留著
    await page.waitForTimeout(300);
    await page.goto('/?action=card');
    await answerDialog(page, '上次有 1 頁', '繼續上次的 1 頁');
    await answerDialog(page, '上次掃好的證件正面', '繼續上次的證件');
    await expect(page.locator('.card-side.is-filled')).toHaveCount(1);
    await expect(page.locator('#choiceDialog')).toBeHidden();

    await page.waitForTimeout(300);
    await page.goto('/?action=card');
    await answerDialog(page, '上次有 1 頁', '繼續上次的 1 頁');
    await answerDialog(page, '上次掃好的證件正面', '刪除，重新開始');
    await expect(card(page)).toBeVisible();
    await expect(page.locator('.card-side.is-filled')).toHaveCount(0);
    await page.goBack();
    await expect(page.locator('#pdfPageCount')).toHaveText('1'); // 多頁文件不受影響
    expect(errors).toEqual([]);
});

test('捷徑：App 已經開著時直接切換，還沒完成的內容不會不見', async ({ page }) => {
    const { dialogs, errors } = watchPage(page);
    await mockLaunchQueue(page);
    await openApp(page, '/?action=card');
    await expect(card(page)).toBeVisible();
    await launch(page, '/?action=card'); // 瀏覽器會再通知一次這次開啟的網址
    await scanFront(page);
    await launch(page, '/?action=card');
    await expect(page.locator('.card-side.is-filled')).toHaveCount(1);
    await launch(page, '/?action=scan');
    await answerDialog(page, '還沒儲存', '留在這裡');
    await expect(card(page)).toBeVisible();
    await launch(page, '/?action=scan');
    await answerDialog(page, '還沒儲存', '放棄並離開');
    await expect(home(page)).toBeVisible();

    await scan(page);
    await toExport(page);
    for (const action of ['card', 'scan']) {
        await launch(page, `/?action=${action}`);
        await expect(page.locator('#appToast')).toContainText('目前這張還沒完成');
        await expect(page.locator('#exportCard')).toBeVisible();
    }
    await addPage(page);
    await page.click('#pdfBadgeToggle');
    await launch(page, '/'); // 按一般的 App 圖示：維持原本的畫面
    await expect(page.locator('#pdfPreviewModal')).toBeVisible();
    await launch(page, '/?action=card');
    await expect(card(page)).toBeVisible();
    await expect(page.locator('#pdfPreviewModal')).toBeHidden();
    await page.goBack();
    await expect(page.locator('#pdfPageCount')).toHaveText('1');
    expect(dialogs).toEqual([]);
    expect(errors).toEqual([]);
});
