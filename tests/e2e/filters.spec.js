import { test, expect } from '@playwright/test';
import { crop, loadPhoto, openApp, photoToScreen, resultSrc, watchPage } from './helpers.js';

// 濾鏡和品質檢查的結果是否正確。照片都由程式畫出來：深色桌面上一張正面拍攝的紙
const PAPER = { x: 150, y: 150, width: 1200, height: 1697 };
const PHOTO = { width: 1500, height: 2000 };

// draw(ctx, w, h) 在瀏覽器裡執行，畫出紙張的內容；blur：紙張糊掉的程度；light：現場光線的顏色
async function loadPaper(page, draw, { desk = '#40444c', blur = 0, light = null, noise = 0 } = {}) {
    const base64 = await page.evaluate(({ draw, desk, blur, light, noise, PAPER, PHOTO }) => {
        const createCanvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
        const paper = createCanvas(PAPER.width, PAPER.height), ink = paper.getContext('2d');
        ink.fillStyle = '#f0f0f0';
        ink.fillRect(0, 0, paper.width, paper.height);
        (0, eval)(`(${draw})`)(ink, paper.width, paper.height);
        const canvas = createCanvas(PHOTO.width, PHOTO.height), ctx = canvas.getContext('2d');
        ctx.fillStyle = desk === 'texture' ? '#777' : desk;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        if (desk === 'texture') {
            ctx.fillStyle = '#444';
            for (let i = 0; i < 6000; i++) ctx.fillRect(i * 7919 % canvas.width, i * 104729 % canvas.height, 12, 12);
        }
        ctx.filter = blur ? `blur(${blur}px)` : 'none';
        ctx.drawImage(paper, PAPER.x, PAPER.y);
        ctx.filter = 'none';
        if (light) {
            ctx.globalCompositeOperation = 'multiply';
            ctx.fillStyle = light;
            ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        if (noise) {
            const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
            let seed = 1;
            const random = () => (seed = seed * 16807 % 2147483647) / 2147483647; // 每次都一樣，測試才穩定
            for (let i = 0; i < image.data.length; i += 4) {
                const value = (random() + random() + random() + random() - 2) * noise * 1.73;
                for (let ch = 0; ch < 3; ch++) image.data[i + ch] += value;
            }
            ctx.putImageData(image, 0, 0);
        }
        return canvas.toDataURL('image/jpeg', 0.97).split(',')[1];
    }, { draw: String(draw), desk, blur, light, noise, PAPER, PHOTO });
    await loadPhoto(page, Buffer.from(base64, 'base64'));
}

// 結果圖片某一塊的平均顏色；區域以 0~1 的比例表示
const meanColor = async (page, region) => page.evaluate(async ({ src, region: [left, top, right, bottom] }) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    const w = canvas.width = image.naturalWidth, h = canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(left * w, top * h, (right - left) * w, (bottom - top) * h);
    const sum = [0, 0, 0];
    for (let i = 0; i < data.length; i++) if (i % 4 < 3) sum[i % 4] += data[i];
    return sum.map(value => Math.round(value / (data.length / 4)));
}, { src: await resultSrc(page), region });
const brightness = async (page, region) => (await meanColor(page, region)).reduce((sum, value) => sum + value) / 3;

async function changeResult(page, action) {
    const before = await resultSrc(page);
    await action();
    await expect.poll(async () => await resultSrc(page) !== before).toBe(true);
    await expect(page.locator('#resultCard')).not.toHaveClass(/is-busy/);
}
const useFilter = (page, name) => changeResult(page, () => page.click(`[data-filter="${name}"]`));

// 深藍標題列（白字）、照片、內文，左下角有一片手的影子
const drawForm = (ctx, w, h) => {
    ctx.fillStyle = '#1f3f73';
    ctx.fillRect(w * 0.06, h * 0.05, w * 0.88, h * 0.09);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 80px sans-serif';
    ctx.fillText('INVOICE 12,500', w * 0.1, h * 0.112);
    ctx.fillStyle = '#333';
    ctx.fillRect(w * 0.06, h * 0.2, w * 0.28, h * 0.22);
    ctx.fillStyle = '#222';
    ctx.font = '30px sans-serif';
    for (let i = 0; i < 24; i++) ctx.fillText(`Item ${i + 1} price 3,200`, w * 0.45, h * 0.22 + i * 48);
    ctx.filter = 'blur(40px)';
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(-200, h * 0.6, w * 0.7 + 200, h);
};
const HEADER = [0.75, 0.07, 0.92, 0.12], PORTRAIT = [0.1, 0.24, 0.3, 0.38], SHADOW = [0.05, 0.75, 0.35, 0.95], BLANK = [0.1, 0.46, 0.4, 0.54];

for (const usesWorker of [true, false]) {
    test(`去陰影、文件（${usesWorker ? '背景處理' : '沒有背景處理時'}）：影子去掉，深色標題列和照片維持深色`, async ({ page }) => {
        const { errors } = watchPage(page);
        if (!usesWorker) await page.addInitScript(() => { delete window.Worker; });
        await openApp(page);
        await loadPaper(page, drawForm, { noise: 3 });
        await crop(page);
        expect(await brightness(page, SHADOW)).toBeLessThan(160);

        await useFilter(page, 'shadow');
        expect(await brightness(page, SHADOW)).toBeGreaterThan(235);
        expect(await brightness(page, BLANK)).toBeGreaterThan(235);
        const [r, g, b] = await meanColor(page, HEADER);
        expect(r).toBeLessThan(60);
        expect(g).toBeLessThan(90);
        expect(b).toBeLessThan(150);
        expect(await brightness(page, PORTRAIT)).toBeLessThan(75);

        await useFilter(page, 'binarize');
        expect(await brightness(page, HEADER)).toBe(0);
        expect(await brightness(page, PORTRAIT)).toBe(0);
        expect(await brightness(page, SHADOW)).toBeGreaterThan(254);
        const title = await brightness(page, [0.1, 0.075, 0.6, 0.115]); // 黑底上的白字
        expect(title).toBeGreaterThan(30);
        expect(title).toBeLessThan(160);
        expect(errors).toEqual([]);
    });
}

test('文件：照片有雜訊時，很小的字也留下小數點', async ({ page }) => {
    await openApp(page);
    await loadPaper(page, (ctx) => {
        ctx.fillStyle = '#222';
        ctx.font = '14px Arial, "Liberation Sans", sans-serif';
        for (let row = 0; row < 20; row++) for (let i = 0; i < 6; i++) ctx.fillText('1 . 5', 100 + i * 180, 200 + row * 60);
    }, { noise: 5 });
    await crop(page);
    await useFilter(page, 'binarize');
    // 每個小數點附近（左右都是空白）都要有黑點
    const kept = await page.evaluate(async ({ src, PAPER }) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const scale = canvas.width / PAPER.width;
        ctx.font = '14px Arial, "Liberation Sans", sans-serif';
        const start = ctx.measureText('1 ').width, width = ctx.measureText('.').width;
        let count = 0;
        for (let row = 0; row < 20; row++) {
            for (let i = 0; i < 6; i++) {
                const { data } = ctx.getImageData(Math.round((100 + i * 180 + start - 1) * scale), Math.round((200 + row * 60 - 4) * scale), Math.ceil((width + 2) * scale), Math.ceil(6 * scale));
                if (data.some((value, index) => index % 4 === 0 && value < 128)) count++;
            }
        }
        return count;
    }, { src: await resultSrc(page), PAPER });
    expect(kept).toBeGreaterThanOrEqual(118); // 共 120 個
});

test('自動白平衡：黃光下的白紙變白；彩色底的證件不會整張偏色', async ({ page }) => {
    await openApp(page);
    const useWhiteBalance = async () => {
        await page.click('#openFiltersBtn');
        await changeResult(page, () => page.check('#chkWhiteBalance'));
        await page.click('#closeFiltersBtn');
    };
    const spread = color => Math.max(...color) - Math.min(...color);
    const WHITE = [0.1, 0.72, 0.4, 0.8], CARD = [0.6, 0.3, 0.9, 0.5];

    await loadPaper(page, (ctx, w, h) => {
        ctx.fillStyle = '#333';
        ctx.fillRect(w * 0.1, h * 0.1, w * 0.5, 60);
    }, { light: 'rgb(255,225,180)' });
    await crop(page);
    expect(spread(await meanColor(page, WHITE))).toBeGreaterThan(50);
    await useWhiteBalance();
    expect(spread(await meanColor(page, WHITE))).toBeLessThan(8);

    for (const color of ['#f0a8b4', '#5fb58a', '#3f7fc8']) {
        await page.reload();
        await openApp(page);
        await loadPaper(page, `(ctx, w, h) => {
            ctx.fillStyle = '${color}';
            ctx.fillRect(0, 0, w, h);
            ctx.fillStyle = '#f4f4f4';
            ctx.fillRect(w * 0.05, h * 0.7, w * 0.5, h * 0.2);
        }`);
        await crop(page);
        const before = await meanColor(page, CARD);
        await page.click('#openFiltersBtn');
        await page.check('#chkWhiteBalance');
        await expect(page.locator('#resultCard')).not.toHaveClass(/is-busy/);
        await page.waitForTimeout(500);
        await expect(page.locator('#resultCard')).not.toHaveClass(/is-busy/);
        const after = await meanColor(page, CARD);
        expect(spread(await meanColor(page, WHITE)), color).toBeLessThan(8);
        before.forEach((value, ch) => expect(Math.abs(value - after[ch]), color).toBeLessThan(10));
    }
});

const drawText = (ctx, w, h) => {
    ctx.fillStyle = '#fafafa';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#222';
    ctx.font = '28px sans-serif';
    for (let y = 80; y < h - 40; y += 52) ctx.fillText('SAMPLE TEXT 3,200 for quality check 12345', 60, y);
};
const notice = page => page.locator('#qualityCheckNotice');

test('品質提醒：只看框內。桌面太亮不會誤報，桌面清楚但文件糊掉仍會提醒', async ({ page }) => {
    await openApp(page);
    await loadPaper(page, drawText, { desk: '#fff', noise: 1 });
    // 白桌面上的白紙不一定抓得到邊；無論如何都不該說太亮
    await expect(notice(page)).not.toContainText('太亮');
    await page.reload();
    await openApp(page);
    await loadPaper(page, drawText, { desk: 'texture', blur: 5 });
    await expect(notice(page)).toContainText('偏糊');
    await expect(notice(page)).not.toContainText('太亮');
    await page.reload();
    await openApp(page);
    await loadPaper(page, drawText, { desk: 'texture' });
    await expect(notice(page)).toHaveText('');
});

test('品質提醒：自己調整框之後，用新的範圍重新檢查', async ({ page }) => {
    await openApp(page);
    // 上半部清楚、下半部很糊
    await loadPaper(page, `(ctx, w, h) => {
        const draw = ${drawText};
        ctx.filter = 'blur(7px)';
        draw(ctx, w, h);
        ctx.filter = 'none';
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, w, h * 0.4);
        ctx.clip();
        draw(ctx, w, h);
        ctx.restore();
    }`);
    await expect(notice(page)).toHaveText('');
    // 把上邊拉到下半部
    const { x, y, width, height } = PAPER;
    await page.mouse.move(...await photoToScreen(page, [x + width / 2, y], PHOTO));
    await page.mouse.down();
    await page.mouse.move(...await photoToScreen(page, [x + width / 2, y + height * 0.55], PHOTO), { steps: 5 });
    await page.mouse.up();
    await expect(notice(page)).toContainText('偏糊');
});

for (const [name, width, height, expected] of [['800 萬畫素', 2448, 3264, '2250 x 3000'], ['1200 萬畫素', 3024, 4032, '2250 x 3000'], ['小照片', 1500, 2000, '']]) {
    test(`照片大小：${name}`, async ({ page }) => {
        await openApp(page);
        const base64 = await page.evaluate(([width, height]) => {
            const canvas = Object.assign(document.createElement('canvas'), { width, height }), ctx = canvas.getContext('2d');
            ctx.fillStyle = '#444';
            ctx.fillRect(0, 0, width, height);
            ctx.fillStyle = '#eee';
            ctx.fillRect(width * 0.1, height * 0.1, width * 0.8, height * 0.8);
            return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
        }, [width, height]);
        await loadPhoto(page, Buffer.from(base64, 'base64'));
        await expect(page.locator('#sourceImageNotice')).toContainText(expected);
    });
}
