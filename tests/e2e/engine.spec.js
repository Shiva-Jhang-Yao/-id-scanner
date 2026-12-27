import { test, expect } from '@playwright/test';
import { CARD, createPhoto, crop, loadPhoto, openApp, photoToScreen, readRegion, resultSrc, scan, watchPage } from './helpers.js';

// 影像引擎在背景執行；失敗時要能自己恢復，使用者不會發現

test('影像引擎：平常只在背景執行，主畫面不另外載入一份', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await scan(page);
    expect(page.workers()).toHaveLength(1);
    expect(await page.evaluate(() => typeof window.cv)).toBe('undefined');
    expect(errors).toEqual([]);
});

for (const [times, workers] of [[1, 1], [2, 0]]) {
    test(`影像引擎：裁切失敗 ${times} 次會重新啟動再試，仍然得到結果`, async ({ page }) => {
        const { errors } = watchPage(page);
        await page.addInitScript((times) => {
            const { postMessage } = Worker.prototype;
            Worker.prototype.postMessage = function (message, ...rest) {
                const isBroken = message.type === 'crop' && times-- > 0;
                return postMessage.call(this, isBroken ? { ...message, type: 'broken' } : message, ...rest);
            };
        }, times);
        await openApp(page);
        await scan(page);
        const { width, height } = await readRegion(page, await resultSrc(page), [0, 0, 1, 1]);
        expect(Math.abs(width / height - 1.586)).toBeLessThan(0.02);
        expect(page.workers()).toHaveLength(workers); // 背景連續失敗就改在主緒執行
        expect(errors).toEqual([]);
    });
}

test('影像引擎：背景執行的程式載入失敗時，改在主緒執行', async ({ page }) => {
    await page.route('**/js/engine/worker.js', route => route.abort());
    await openApp(page);
    await scan(page);
    expect(page.workers()).toHaveLength(0);
});

test('影像引擎：完全載入失敗時說明原因', async ({ page }) => {
    await page.route('**/vendor/opencv-*.js', route => route.abort());
    await page.goto('/');
    await expect(page.locator('#engineStatusText')).toContainText('影像引擎載入失敗');
});

test('影像引擎：照片先選好、引擎後載入，也會自動抓邊，而且沒有多餘的上一步', async ({ page }) => {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route('**/vendor/opencv-*.js', async (route) => { await held; await route.continue(); });
    await page.goto('/');
    await expect(page.locator('#processBtn')).toBeDisabled();
    await page.setInputFiles('#galleryInput', { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: await createPhoto(page) });
    await expect(page.locator('#imageAnalysisTitle')).toHaveText('等待影像引擎');
    release();
    await expect(page.locator('#imageAnalysisMessage')).toContainText('已自動抓邊', { timeout: 30_000 });
    await expect(page.locator('#btnUndo')).toBeDisabled();
    await crop(page);
});

// ---------- 旋轉照片 ----------

const photoPixels = page => page.evaluate(async () => {
    const canvas = document.getElementById('canvas');
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    return `${canvas.width}x${canvas.height} ${hash.join()}`;
});

test('旋轉照片：轉一圈後每個像素都和原本相同，框和復原步驟跟著轉', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await loadPhoto(page, await createPhoto(page));
    await page.evaluate(() => { document.getElementById('autoSnap').checked = false; });
    const original = await photoPixels(page);

    // 把上邊往下拉到 480，裁掉文字；旋轉後不用確認，也不會重新抓邊
    await page.mouse.move(...await photoToScreen(page, [800, 280]));
    await page.mouse.down();
    await page.mouse.move(...await photoToScreen(page, [800, 480]), { steps: 6 });
    await page.mouse.up();
    await page.click('#btnRotate');
    await expect(page.locator('#choiceDialog')).toBeHidden();
    expect(await photoPixels(page)).toMatch(/^1200x1600 /);
    await crop(page);
    const adjusted = await readRegion(page, await resultSrc(page), [0.03, 0.03, 0.97, 0.97]);
    expect(adjusted.height).toBeGreaterThan(adjusted.width); // 橫的證件轉成直的
    expect(adjusted.min).toBeGreaterThan(200);               // 文字在框外

    // 上一步：回到自動抓到的框，方向仍然是轉過的，文字在右上角
    await page.click('#reeditBtn');
    await page.click('#btnUndo');
    await crop(page);
    const src = await resultSrc(page);
    expect((await readRegion(page, src, [0.65, 0.05, 0.92, 0.5])).min).toBeLessThan(100);
    expect((await readRegion(page, src, [0.05, 0.05, 0.5, 0.95])).min).toBeGreaterThan(200);

    await page.click('#reeditBtn');
    for (let i = 0; i < 3; i++) await page.click('#btnRotate');
    expect(await photoPixels(page)).toBe(original);
    expect(errors).toEqual([]);
});

test('旋轉照片：還在抓邊時旋轉，仍然會抓到邊', async ({ page }) => {
    await openApp(page);
    const base64 = (await createPhoto(page)).toString('base64');
    await page.evaluate((base64) => {
        // 一開始抓邊就旋轉
        const { postMessage } = Worker.prototype;
        let rotated = false;
        Worker.prototype.postMessage = function (message, ...rest) {
            postMessage.call(this, message, ...rest);
            if (message.type !== 'detect' || rotated) return;
            rotated = true;
            document.getElementById('btnRotate').click();
        };
        const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
        const data = new DataTransfer();
        data.items.add(new File([bytes], 'photo.jpg', { type: 'image/jpeg' }));
        const input = document.getElementById('galleryInput');
        input.files = data.files;
        input.dispatchEvent(new Event('change'));
    }, base64);
    await expect(page.locator('#imageAnalysisMessage')).toContainText('已自動抓邊', { timeout: 20_000 });
    await crop(page);
    const { width, height } = await readRegion(page, await resultSrc(page), [0, 0, 1, 1]);
    expect(Math.abs(height / width - CARD.quad[1][0] / 631 + 300 / 631)).toBeLessThan(0.03);
});

test('自動吸附：放開角點後貼齊紙邊，可以還原；馬上裁切也會等它完成', async ({ page }) => {
    await openApp(page);
    await loadPhoto(page, await createPhoto(page));
    const [x, y] = await photoToScreen(page, CARD.quad[0]);
    const dragCorner = async (dx, dy) => {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 5 });
        await page.mouse.up();
    };
    await dragCorner(-14, -14);
    await expect(page.locator('#snapToast')).toBeVisible();
    await crop(page);
    const { width, height } = await readRegion(page, await resultSrc(page), [0, 0, 1, 1]);
    expect(Math.abs(width / height - 1.586)).toBeLessThan(0.02);
    expect((await readRegion(page, await resultSrc(page), [0.01, 0.01, 0.05, 0.05])).min).toBeGreaterThan(200); // 沒有桌面
});
