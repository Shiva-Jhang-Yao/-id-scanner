import { test, expect } from '@playwright/test';
import { addPage, CARD, createPhoto, crop, findLayoutProblems, loadPhoto, openApp, photoToScreen, scan, tapPhoto, toExport, watchPage } from './helpers.js';

const [TOP_LEFT] = CARD.quad;

async function openEditor(page, photo = CARD) {
    await openApp(page);
    await loadPhoto(page, await createPhoto(page, photo));
}

const setAutoSnap = (page, on) => page.evaluate((checked) => { document.getElementById('autoSnap').checked = checked; }, on);

// 選取的控制點是黃色的，從畫面上找出它的位置（照片像素）
const selectedHandle = page => page.evaluate(() => {
    const photo = document.getElementById('canvas'), canvas = document.getElementById('cropOverlay');
    const { data, width } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    let count = 0, sumX = 0, sumY = 0;
    for (let i = 0; i < data.length; i += 4) {
        if (Math.abs(data[i] - 255) + Math.abs(data[i + 1] - 235) + Math.abs(data[i + 2] - 59) > 12) continue;
        count++;
        sumX += i / 4 % width;
        sumY += Math.floor(i / 4 / width);
    }
    if (!count) return null;
    const area = canvas.getBoundingClientRect(), box = photo.getBoundingClientRect();
    return [
        (area.left + (sumX / count + 0.5) / width * area.width - box.left) / box.width * photo.width,
        (area.top + (sumY / count + 0.5) / canvas.height * area.height - box.top) / box.height * photo.height
    ];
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

// 打開面板時，照片整張都在面板旁邊（直放在上方、橫放在左邊），沒有被蓋住
async function checkSheet(page, [open, panel, close], photo) {
    await page.click(open);
    await expect(page.locator(close)).toBeInViewport({ ratio: 1 });
    await expect.poll(async () => {
        const image = await page.locator(photo).boundingBox(), sheet = await page.locator(panel).boundingBox();
        const settled = Math.abs(sheet.y + sheet.height - page.viewportSize().height) < 1; // 等面板滑到定位才量
        return settled && image.y >= 0 && image.height > 100 && (image.y + image.height <= sheet.y + 1 || image.x + image.width <= sheet.x + 1);
    }).toBe(true);
    expect(await findLayoutProblems(page)).toEqual([]);
    await page.click(close);
    await expect(page.locator(panel)).toBeHidden();
}

// A4 直式：圖片最高，最容易把按鈕擠出畫面
const A4 = { width: 1500, height: 2000, quad: [[250, 180], [1250, 180], [1250, 1594], [250, 1594]] };

for (const [width, height] of [[320, 568], [360, 640], [390, 664], [412, 800], [740, 340], [820, 1180]]) {
    test(`版面：${width} × ${height} 的每個畫面都不用捲動，按鈕都看得到`, async ({ page }) => {
        await page.addInitScript(() => { navigator.canShare = () => true; });
        await page.setViewportSize({ width, height });
        await openApp(page);
        const check = async screen => expect(await findLayoutProblems(page), screen).toEqual([]);
        await check('首頁');
        await loadPhoto(page, await createPhoto(page, A4));
        await check('裁切');
        await tapPhoto(page, A4.quad[0], A4);
        await expect(page.locator('#nudgeRow')).toBeVisible();
        await check('裁切：方向鍵');
        await checkSheet(page, ['#openAdvancedBtn', '#advancedPanel', '#closeAdvancedBtn'], '#canvas');
        await crop(page);
        await check('調整');
        await checkSheet(page, ['#openFiltersBtn', '#floatingControls', '#closeFiltersBtn'], '#resultImage');
        await toExport(page);
        await check('匯出');
        expect((await page.locator('#shareBtn').boundingBox()).height).toBeLessThan(56); // 文字沒有斷成兩行
        expect((await page.locator('#exportImage').boundingBox()).height).toBeGreaterThan(180);
        await addPage(page);
        await check('首頁：有多頁文件');
        await page.click('#pdfBadgeToggle');
        await check('多頁預覽');
        await page.click('#btnClosePreview');
        await scan(page);
        await expect(page.locator('#quickAddBtn')).toBeVisible();
        await check('調整：加入第 2 頁');
    });
}

test('調整畫面：點擊後真的放大，並以點到的位置為中心', async ({ page }) => {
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
        await page.click(n === 1 ? '#toExportBtn' : '#quickAddBtn'); // 第 2 頁起可以直接加入
        if (n === 1) await page.click('#addToPdfBtn');
        await expect(page.locator('#appToast')).toHaveText(`已加入第 ${n} 頁`);
    }
    await expect(page.locator('#appToast')).toBeHidden({ timeout: 6000 }); // 自動消失
});
