import { test, expect } from '@playwright/test';
import { addPage, answerDialog, createPhoto, crop, loadPhoto, openApp, readRegion, resultSrc, watchPage } from './helpers.js';

// 載入照片，並從原始照片裁切

// 在 JPEG 開頭插入 EXIF 方向 6（順時針轉 90 度才是正的）
function withOrientation(jpeg) {
    const exif = Buffer.from('ffe1002245786966000049492a00080000000100120103000100000006000000' + '00000000', 'hex');
    return Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);
}

// 1200 萬畫素；證件 2400 × 1513，文字在左上角
const PHOTO = { width: 4000, height: 3000, quad: [[800, 700], [3200, 700], [3200, 2213], [800, 2213]] };

const workingSize = page => page.evaluate(() => {
    const { width, height } = document.getElementById('canvas');
    return [width, height];
});
const resultSize = async (page) => {
    const { width, height } = await readRegion(page, await resultSrc(page), [0, 0, 1, 1]);
    return [width, height];
};
const isNear = (actual, expected, tolerance = 0.01) => actual.forEach((value, i) => expect(Math.abs(value / expected[i] - 1)).toBeLessThan(tolerance));
const darkest = async (page, region) => (await readRegion(page, await resultSrc(page), region)).min;

for (const [name, width, height, expected] of [['1200 萬畫素', 4032, 3024, [3000, 2250]], ['800 萬畫素', 3264, 2448, [3000, 2250]], ['小照片', 1600, 1200, [1600, 1200]]]) {
    test(`載入：${name}調整時用的大小`, async ({ page }) => {
        await openApp(page);
        const quad = [[0.2, 0.2], [0.8, 0.2], [0.8, 0.7], [0.2, 0.7]].map(([x, y]) => [x * width, y * height]);
        await loadPhoto(page, await createPhoto(page, { width, height, quad }));
        expect(await workingSize(page)).toEqual(expected);
        await expect(page.locator('#sourceImageNotice')).toHaveText('');
    });
}

test('大照片：從原始照片裁切，細節比縮小的照片清楚', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    // 相隔 2 像素的黑白細線：縮小之後會糊成灰色
    const base64 = await page.evaluate(([width, height]) => {
        const canvas = Object.assign(document.createElement('canvas'), { width, height }), ctx = canvas.getContext('2d');
        ctx.fillStyle = '#40444c';
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = '#f0f0ee';
        ctx.fillRect(800, 700, 2400, 1513);
        ctx.fillStyle = '#111';
        for (let x = 1600; x < 2400; x += 4) ctx.fillRect(x, 1200, 2, 400);
        return canvas.toDataURL('image/jpeg', 0.97).split(',')[1];
    }, [PHOTO.width, PHOTO.height]);
    await loadPhoto(page, Buffer.from(base64, 'base64'));
    await crop(page);
    isNear(await resultSize(page), [2400, 1513]);
    const { min, max } = await readRegion(page, await resultSrc(page), [0.45, 0.4, 0.55, 0.5]);
    expect(max - min).toBeGreaterThan(150);

    // 換濾鏡維持同樣大小
    const before = await resultSrc(page);
    await page.click('[data-filter="binarize"]');
    await expect.poll(async () => await resultSrc(page) !== before).toBe(true);
    isNear(await resultSize(page), [2400, 1513]);
    expect(errors).toEqual([]);
});

test('大照片：結果長邊最多 3508（A4 用 300 dpi 列印）', async ({ page }) => {
    await openApp(page);
    await loadPhoto(page, await createPhoto(page, { width: 6000, height: 4500, quad: [[400, 400], [5600, 400], [5600, 3678], [400, 3678]] }));
    await crop(page);
    isNear(await resultSize(page), [3508, 2212]);
    expect(await darkest(page, [0.01, 0.01, 0.1, 0.1])).toBeLessThan(110); // 文字在左上角
});

test('大照片：依 EXIF 轉正，再旋轉照片，裁切的位置都正確', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await loadPhoto(page, withOrientation(await createPhoto(page, PHOTO)));
    expect(await workingSize(page)).toEqual([2250, 3000]);
    // 順時針轉 90 度：左上角的文字到了右上角
    await crop(page);
    isNear(await resultSize(page), [1513, 2400]);
    expect(await darkest(page, [0.75, 0.02, 0.98, 0.2])).toBeLessThan(100);
    expect(await darkest(page, [0.02, 0.02, 0.7, 0.98])).toBeGreaterThan(200);
    // 再轉 90 度：到了右下角
    await page.click('#reeditBtn');
    await page.click('#btnRotate');
    await crop(page);
    isNear(await resultSize(page), [2400, 1513]);
    expect(await darkest(page, [0.75, 0.75, 0.98, 0.98])).toBeLessThan(100);
    expect(await darkest(page, [0.02, 0.02, 0.98, 0.7])).toBeGreaterThan(200);

    // 加入多頁後重新調整：方向和範圍都還在，仍然從原始照片裁切
    await addPage(page);
    await page.click('#pdfBadgeToggle');
    await page.locator('.pdf-page-image').first().click();
    await page.click('#editPageBtn');
    await expect(page.locator('#resultCard')).toBeVisible();
    await page.click('#reeditBtn');
    expect(await workingSize(page)).toEqual([3000, 2250]);
    await crop(page);
    isNear(await resultSize(page), [2400, 1513]);
    expect(await darkest(page, [0.75, 0.75, 0.98, 0.98])).toBeLessThan(100);
    expect(errors).toEqual([]);
});

test('大照片：裁切時讀不到原始照片，改用縮小的照片', async ({ page }) => {
    const { errors } = watchPage(page);
    await page.addInitScript(() => {
        const { postMessage } = Worker.prototype;
        Worker.prototype.postMessage = function (message, ...rest) {
            if (message.type === 'crop') message.payload.original.file = new File(['broken'], 'broken.jpg', { type: 'image/jpeg' });
            return postMessage.call(this, message, ...rest);
        };
    });
    await openApp(page);
    await loadPhoto(page, await createPhoto(page, PHOTO));
    await crop(page);
    isNear(await resultSize(page), [1800, 1135]);
    expect(errors).toEqual([]);
});

test('超大照片：避免記憶體不足，用縮小的照片裁切', async ({ page }) => {
    await openApp(page);
    await loadPhoto(page, await createPhoto(page, { width: 6600, height: 4950, quad: [[1320, 1155], [5280, 1155], [5280, 3650], [1320, 3650]] }));
    await crop(page);
    isNear(await resultSize(page), [1800, 1134]);
});

test('照片讀取後無法開啟：說明並回到首頁', async ({ page }) => {
    await page.addInitScript(() => {
        const { drawImage } = CanvasRenderingContext2D.prototype;
        CanvasRenderingContext2D.prototype.drawImage = function (...args) {
            if (this.canvas.id === 'canvas') throw new Error('記憶體不足');
            return drawImage.apply(this, args);
        };
    });
    await openApp(page);
    await page.setInputFiles('#galleryInput', { name: 'a.jpg', mimeType: 'image/jpeg', buffer: await createPhoto(page) });
    await answerDialog(page, '照片無法開啟', '知道了');
    await expect(page.locator('#btnGallery')).toBeVisible();
});

test('大照片：記憶體少的手機只用縮小的照片，並說明', async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'deviceMemory', { get: () => 2 }));
    await openApp(page);
    await loadPhoto(page, await createPhoto(page, PHOTO));
    expect(await workingSize(page)).toEqual([2000, 1500]);
    await expect(page.locator('#sourceImageNotice')).toContainText('2000 x 1500');
    await crop(page);
    isNear(await resultSize(page), [1200, 756]);
});
