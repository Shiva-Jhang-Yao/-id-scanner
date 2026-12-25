import { test, expect } from '@playwright/test';
import { CARD, createPhoto, crop, loadPhoto, openApp, photoToScreen, scan, tapPhoto, watchPage } from './helpers.js';

const [TOP_LEFT] = CARD.quad;

async function openEditor(page, photo = CARD) {
    await openApp(page);
    await loadPhoto(page, await createPhoto(page, photo));
}

const setAutoSnap = (page, on) => page.evaluate((checked) => { document.getElementById('autoSnap').checked = checked; }, on);

// 選取的控制點是黃色的，從畫面上找出它的位置（照片像素）
const selectedHandle = page => page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    const { data, width } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    let count = 0, sumX = 0, sumY = 0;
    for (let i = 0; i < data.length; i += 4) {
        if (Math.abs(data[i] - 255) + Math.abs(data[i + 1] - 235) + Math.abs(data[i + 2] - 59) > 12) continue;
        count++;
        sumX += i / 4 % width;
        sumY += Math.floor(i / 4 / width);
    }
    return count ? [sumX / count, sumY / count] : null;
});

async function drag(page, [x, y], [dx, dy]) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    await page.mouse.up();
}

test('角點：第一次就能拖曳，而且不會跳到手指的位置', async ({ page }) => {
    await openEditor(page);
    await setAutoSnap(page, false);
    const pixel = CARD.width / (await page.locator('#canvas').boundingBox()).width;
    const [x, y] = await photoToScreen(page, TOP_LEFT);
    await drag(page, [x - 12, y + 10], [-40, -30]); // 沒有對準角點，在旁邊按下
    const [handleX, handleY] = await selectedHandle(page);
    // 開始移動前有一小段不算，所以會比手指移動的量少一點，但絕不會多出按下時的偏移
    const movedX = (TOP_LEFT[0] - handleX) / pixel, movedY = (TOP_LEFT[1] - handleY) / pixel;
    expect(movedX).toBeGreaterThan(28);
    expect(movedX).toBeLessThan(42);
    expect(movedY).toBeGreaterThan(20);
    expect(movedY).toBeLessThan(32);

    await page.click('#btnUndo');
    const [backX, backY] = await selectedHandle(page);
    expect(Math.hypot(backX - TOP_LEFT[0], backY - TOP_LEFT[1])).toBeLessThan(12);
});

test('角點：輕點只會選取，改用方向鍵微調', async ({ page }) => {
    await openEditor(page);
    await expect(page.locator('#editorHint')).toContainText('裁切比例：證件');
    const photo = await page.locator('#canvas').boundingBox();
    await tapPhoto(page, TOP_LEFT);
    await expect(page.locator('#magnifier')).toBeVisible();
    await expect(page.locator('#btnUndo')).toBeDisabled(); // 沒有移動
    expect(await page.locator('#canvas').boundingBox()).toEqual(photo); // 換成方向鍵時照片沒有移動
    const [before] = await selectedHandle(page);
    await page.click('#btnRight');
    expect((await selectedHandle(page))[0] - before).toBeCloseTo(5, 0);
    await expect(page.locator('#btnUndo')).toBeEnabled();

    await tapPhoto(page, [800, 100]); // 點空白處取消選取
    await expect(page.locator('#nudgeRow')).toBeHidden();
    await expect(page.locator('#magnifier')).toBeHidden();
});

test('縮放：沒放大時不會被拖走，放大後可以還原', async ({ page, context }) => {
    await openEditor(page);
    const canvas = page.locator('#canvas'), frame = await page.locator('.canvas-container').boundingBox();
    const original = await canvas.boundingBox();
    await drag(page, await photoToScreen(page, [800, 100]), [150, 60]);
    expect(await canvas.boundingBox()).toEqual(original);
    await expect(page.locator('#btnResetZoom')).toBeHidden();

    const client = await context.newCDPSession(page);
    const touch = (type, points) => client.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    const cx = original.x + original.width / 2, cy = original.y + original.height / 2;
    await touch('touchStart', [[cx - 30, cy], [cx + 30, cy]]);
    for (let i = 1; i <= 5; i++) await touch('touchMove', [[cx - 30 - i * 12, cy], [cx + 30 + i * 12, cy]]);
    await touch('touchEnd', []);
    const zoomed = await canvas.boundingBox();
    expect(zoomed.width / original.width).toBeCloseTo(3, 0);

    // 一直往右下拖，照片仍然蓋滿畫面，最多露出一點邊
    for (let i = 0; i < 6; i++) await drag(page, [frame.x + 60, frame.y + 40], [250, 200]);
    const panned = await canvas.boundingBox();
    expect(panned.x - frame.x).toBeLessThanOrEqual(25);
    expect(panned.y - frame.y).toBeLessThanOrEqual(Math.max(25, (frame.height - panned.height) / 2 + 1));
    await page.click('#btnResetZoom');
    expect(await canvas.boundingBox()).toEqual(original);
});

test('抓不到邊時說明原因，並可以換個方式', async ({ page }) => {
    await openApp(page);
    await loadPhoto(page, await createPhoto(page, { ...CARD, paper: '#40444c', text: '' }));
    await expect(page.locator('#detectFailedNotice')).toContainText('沒有找到文件邊緣');
    await page.click('#btnTryOtherDetect');
    await expect(page.locator('#detectionAlgo')).toBeInViewport();
    await page.click('#closeAdvancedBtn');
    await drag(page, await photoToScreen(page, [120, 120]), [20, 20]); // 自己調整後就不再提示
    await tapPhoto(page, [800, 500]);
    await expect(page.locator('#detectFailedNotice')).toBeHidden();
});

for (const [width, height] of [[320, 568], [390, 664], [740, 340]]) {
    test(`版面：${width} × ${height} 的編輯頁不用捲動，按鈕都夠大`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await openEditor(page);
        const check = () => page.evaluate(() => ({
            scrolls: document.documentElement.scrollHeight > window.innerHeight,
            bad: [...document.querySelectorAll('#editorCard button')].filter(el => el.offsetParent).filter((el) => {
                const { left, top, right, bottom } = el.getBoundingClientRect();
                return right - left < 44 || bottom - top < 44 || left < 0 || top < 0 || right > innerWidth || bottom > innerHeight
                    || el.scrollWidth > el.clientWidth + 1;
            }).map(el => el.id)
        }));
        expect(await check()).toEqual({ scrolls: false, bad: [] });
        await tapPhoto(page, TOP_LEFT);
        await expect(page.locator('#nudgeRow')).toBeVisible();
        expect(await check()).toEqual({ scrolls: false, bad: [] });
        // 打開面板時，照片整張都在面板上方
        for (const [open, panel, close] of [['#openFiltersBtn', '#floatingControls', '#closeFiltersBtn'], ['#openAdvancedBtn', '#advancedPanel', '#closeAdvancedBtn']]) {
            await page.click(open);
            await expect(page.locator(close)).toBeInViewport({ ratio: 1 });
            await expect.poll(async () => {
                const photo = await page.locator('#canvas').boundingBox(), sheet = await page.locator(panel).boundingBox();
                const settled = Math.abs(sheet.y + sheet.height - height) < 1; // 等面板滑到定位才量
                return settled && photo.y >= 0 && photo.y + photo.height <= sheet.y + 1;
            }).toBe(true);
            await page.click(close);
            await expect(page.locator(panel)).toBeHidden();
        }
    });
}

test('結果頁：點擊後真的放大，並以點到的位置為中心', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await scan(page);
    const small = await page.locator('#resultImage').boundingBox();
    await page.locator('#resultImage').click({ position: { x: small.width * 0.5, y: small.height * 0.5 } });
    const viewer = page.locator('#resultViewer');
    await expect(viewer).toBeVisible();
    const large = await page.locator('#resultViewerImage').boundingBox();
    expect(large.width / small.width).toBeGreaterThan(2.2);
    expect(Math.abs(large.x + large.width / 2 - 195)).toBeLessThan(10); // 畫面寬 390
    await page.goBack(); // 返回鍵只關閉放大檢視
    await expect(viewer).toBeHidden();
    await expect(page.locator('#resultCard')).toBeVisible();
    for (const close of [() => page.click('#resultViewerClose'), () => page.keyboard.press('Escape')]) {
        await page.click('#resultImage');
        await expect(viewer).toBeVisible();
        await close();
        await expect(viewer).toBeHidden();
    }
    expect(errors).toEqual([]);
});

test('加入多頁後會說明加到第幾頁', async ({ page }) => {
    await openApp(page);
    for (const n of [1, 2]) {
        await loadPhoto(page, await createPhoto(page));
        await crop(page);
        await page.click('#addToPdfBtn');
        await expect(page.locator('#appToast')).toHaveText(`已加入第 ${n} 頁`);
    }
    await expect(page.locator('#appToast')).toBeHidden({ timeout: 6000 }); // 自動消失
});
