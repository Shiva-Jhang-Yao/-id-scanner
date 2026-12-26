import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { addPage, applyMarkup, crop, download, dragOnMarkup, loadPhoto, openApp, resultSrc, saveAs, watchPage } from './helpers.js';

const isPng = src => src.startsWith('data:image/png');

// 光線不足的照片：紙張有明暗變化和雜訊，上面有深色字、淡色字
async function loadNoisyPhoto(page) {
    const base64 = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 1500;
        canvas.height = 2000;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#4a5058';
        ctx.fillRect(0, 0, 1500, 2000);
        ctx.fillStyle = '#e6e3dc';
        ctx.fillRect(150, 150, 1200, 1697);
        ctx.font = '60px sans-serif';
        ctx.fillStyle = '#2a2a2a';
        ctx.fillText('DARK TEXT 123', 250, 400);
        ctx.fillStyle = '#999';
        ctx.fillText('LIGHT TEXT 456', 250, 600);
        const shade = ctx.createLinearGradient(0, 0, 1500, 2000);
        shade.addColorStop(0, 'rgba(0,0,0,0)');
        shade.addColorStop(1, 'rgba(0,0,0,0.35)');
        ctx.fillStyle = shade;
        ctx.fillRect(0, 0, 1500, 2000);
        const image = ctx.getImageData(0, 0, 1500, 2000);
        let seed = 1;
        const random = () => (seed = seed * 16807 % 2147483647) / 2147483647; // 每次都一樣，測試才穩定
        for (let i = 0; i < image.data.length; i += 4) {
            const noise = (random() - 0.5) * 24;
            for (let ch = 0; ch < 3; ch++) image.data[i + ch] += noise;
        }
        ctx.putImageData(image, 0, 0);
        return canvas.toDataURL('image/jpeg', 0.92).split(',')[1];
    });
    await loadPhoto(page, Buffer.from(base64, 'base64'));
}

// 黑點占某一塊的百分比；區域以 0~1 的比例表示
const inkPercent = (page, src, region) => page.evaluate(async ({ src, region: [left, top, right, bottom] }) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    const w = canvas.width = image.naturalWidth, h = canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(left * w, top * h, (right - left) * w, (bottom - top) * h);
    let ink = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] < 128) ink++;
    return ink / (data.length / 4) * 100;
}, { src, region });

async function useDocumentFilter(page) {
    const before = await resultSrc(page);
    await page.click('[data-filter="binarize"]');
    await expect.poll(async () => await resultSrc(page) !== before).toBe(true);
    await expect(page.locator('#resultCard')).not.toHaveClass(/is-busy/);
    return resultSrc(page);
}

for (const [name, usesWorker] of [['背景處理', true], ['沒有背景處理時', false]]) {
    test(`文件濾鏡（${name}）：雜訊不會變成黑點，淡色字還在，檔案更小`, async ({ page }) => {
        const { errors } = watchPage(page);
        if (!usesWorker) await page.addInitScript(() => { delete window.Worker; });
        await openApp(page);
        await loadNoisyPhoto(page);
        await crop(page);
        const original = await resultSrc(page), result = await useDocumentFilter(page);
        expect(isPng(result)).toBe(true);
        expect(result.length).toBeLessThan(original.length / 4);
        expect(await inkPercent(page, result, [0.05, 0.4, 0.95, 0.95])).toBeLessThan(0.02); // 空白處
        expect(await inkPercent(page, result, [0.08, 0.1, 0.5, 0.16])).toBeGreaterThan(8);   // 深色字
        expect(await inkPercent(page, result, [0.08, 0.22, 0.5, 0.28])).toBeGreaterThan(8);  // 淡色字
        expect(errors).toEqual([]);
    });
}

test('文件濾鏡：存成 JPG 是真的 JPG，PDF 用 1 位元黑白；旋轉和遮蓋後維持小檔案', async ({ page }) => {
    const { errors } = watchPage(page);
    await openApp(page);
    await loadNoisyPhoto(page);
    await crop(page);
    await useDocumentFilter(page);
    await page.click('#rotateResultBtn');
    await expect(page.locator('#resultCard')).not.toHaveClass(/is-busy/);
    await page.click('#redactBtn');
    await dragOnMarkup(page, [0.2, 0.2], [0.6, 0.4]);
    await applyMarkup(page);
    const redacted = await resultSrc(page);
    expect(isPng(redacted)).toBe(true);
    expect(await inkPercent(page, redacted, [0.25, 0.25, 0.55, 0.35])).toBe(100);

    const jpg = await readFile(await (await download(page, () => saveAs(page, 'jpg'))).path());
    expect([...jpg.subarray(0, 3)]).toEqual([0xFF, 0xD8, 0xFF]);
    await page.click('[data-format="pdf"]');
    await expect(page.locator('#exportMeta')).toContainText(`${Math.round((redacted.length - redacted.indexOf(',')) * 0.75 / 1024)} KB`);
    const pdf = await readFile(await (await download(page, () => page.click('#saveBtn'))).path());
    expect(pdf.toString('latin1')).toContain('/BitsPerComponent 1\n');
    expect(pdf.length).toBeLessThan(jpg.length / 2);
    await addPage(page);
    await expect(page.locator('#pdfPageCount')).toHaveText('1');
    expect(errors).toEqual([]);
});
