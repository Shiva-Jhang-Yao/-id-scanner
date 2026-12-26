import { test, expect } from '@playwright/test';
import { download, openApp, saveAs, scan, waitForEngine, watchPage } from './helpers.js';
import { startServer } from '../server.js';

test.use({ serviceWorkers: 'allow' });

const VERSION = /v\d+\.\d+\.\d+/;
const badge = page => page.locator('.version-badge');

let server;
let newVersion; // 設定後，網站就像剛發布了新版
test.beforeEach(async () => {
    newVersion = '';
    server = await startServer({
        transform: (pathname, body) => (newVersion && ['/', '/index.html', '/sw.js'].includes(pathname)
            ? body.toString().replace(VERSION, newVersion) : body)
    });
});
test.afterEach(() => server.close());

test('離線：安裝後沒有網路也能掃描並匯出 PDF，而且不連第三方網站', async ({ page, context }) => {
    const external = [];
    page.on('request', (request) => {
        const url = request.url();
        if (url.startsWith('http') && !url.startsWith(server.url)) external.push(url);
    });
    await openApp(page, server.url);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await context.setOffline(true);
    await page.reload();
    await waitForEngine(page);
    await scan(page);
    const file = await download(page, () => saveAs(page, 'pdf'));
    expect(file.suggestedFilename()).toMatch(/\.pdf$/);
    expect(external).toEqual([]);
});

test('離線：從帶有參數的連結開啟也能用', async ({ page, context }) => {
    await openApp(page, server.url);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await context.setOffline(true);
    await page.goto(`${server.url}?fbclid=test`);
    await waitForEngine(page);
    await page.goto(`${server.url}?action=card`); // 長按 App 圖示的捷徑
    await expect(page.locator('#cardModeCard')).toBeVisible();
});

test('更新：發布新版後跳出提示，按下更新就換成新版', async ({ page }) => {
    watchPage(page);
    await openApp(page, server.url);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.reload();
    await expect(page.locator('#updateToast')).toBeHidden();

    newVersion = 'v99.0.0';
    await page.reload();
    await expect(page.locator('#updateToast')).toBeVisible();
    await expect(badge(page)).not.toHaveText(/v99\.0\.0/);
    await page.click('#updateToastApply');
    await expect(badge(page)).toHaveText(/v99\.0\.0/);
});
