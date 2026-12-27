import { test, expect } from '@playwright/test';
import { crop, createPhoto, findLayoutProblems, loadCv, loadPhoto, openApp, readRegion, resultSrc, watchPage } from './helpers.js';
import { getCutOffSides } from '../../js/aspect-ratio.js';
import { SCENES, drawScene } from './scenes.js';

// 四個角都要在照片對角線的 1% 以內（1500 × 2000 的照片約 25 像素）
const MAX_ERROR = 0.01;


// 直接測試偵測函式，不需要打開 App
async function openDetector(page) {
    await page.goto('/js/state.js');
    await loadCv(page);
}

for (const scene of SCENES) {
    test(`自動抓邊：${scene.name}`, async ({ page }) => {
        await openDetector(page);
        const { error, found, quad, width, height } = await page.evaluate(async ({ scene, source }) => {
            const { canvas, quad } = new Function(`return ${source}`)()(scene);
            const { detectDocument } = await import('/js/detection/document-detector.js');
            const result = await detectDocument(window.cv, canvas, { targetHeight: 800, methods: ['contour', 'line', 'ransac'] });
            if (!result) return { found: false };
            // 沒拍到的部分：改用紙邊和照片外緣的交點
            const clip = (points, depth) => points.flatMap((p, i) => {
                const q = points[(i + 1) % points.length], a = depth(p), b = depth(q);
                const cross = p.map((v, k) => v + (q[k] - v) * a / (a - b));
                return [...(a >= 0 ? [p] : []), ...(a >= 0 !== b >= 0 ? [cross] : [])];
            });
            const inPhoto = [p => p[0], p => p[1], p => canvas.width - p[0], p => canvas.height - p[1]].reduce(clip, quad);
            const distances = inPhoto.map(([x, y]) => Math.min(...result.quad.map(p => Math.hypot(p.x - x, p.y - y))));
            return { found: true, error: Math.max(...distances) / Math.hypot(canvas.width, canvas.height), quad: result.quad, width: canvas.width, height: canvas.height };
        }, { scene, source: drawScene.toString() });
        expect(found, '沒有找到文件').toBe(true);
        expect(error).toBeLessThan(scene.maxError || MAX_ERROR);
        expect(getCutOffSides(quad, width, height).length > 0).toBe(!!scene.cutOff);
    });
}

test('自動抓邊：只有桌面時不會亂框', async ({ page }) => {
    await openDetector(page);
    const result = await page.evaluate(async () => {
        const canvas = Object.assign(document.createElement('canvas'), { width: 1500, height: 2000 });
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#999';
        ctx.fillRect(0, 0, 1500, 2000);
        const { detectDocument } = await import('/js/detection/document-detector.js');
        return detectDocument(window.cv, canvas, { targetHeight: 800, methods: ['contour', 'line', 'ransac'] });
    });
    expect(result).toBeNull();
});

for (const [width, height] of [[320, 568], [390, 664], [740, 340]]) {
    test(`沒拍完整：提醒重拍，內容不會被切掉（${width}×${height}）`, async ({ page }) => {
        const { errors } = watchPage(page);
        await openApp(page);
        await page.setViewportSize({ width, height });
        // 上面和左邊都超出照片，文字很靠近照片外緣
        const photo = { width: 1500, height: 2000, quad: [[-60, -100], [1150, -100], [1150, 1500], [-60, 1500]] };
        await loadPhoto(page, await createPhoto(page, photo));
        await expect(page.locator('#imageAnalysisMessage')).toHaveText('文件好像沒有拍完整，建議重拍。');
        await expect(page.locator('#qualityCheckNotice')).toContainText('文件的上面和左邊沒有拍完整，建議重拍。');
        await expect(page.locator('#ratioHint')).toHaveText('裁切比例：依邊框'); // 不硬套成證件或 A4，才不會變形
        expect(await findLayoutProblems(page)).toEqual([]);
        await crop(page);
        await expect(page.locator('#resultQualityInfo')).toContainText('沒有拍完整');
        const { width: w, height: h } = await readRegion(page, await resultSrc(page), [0, 0, 1, 1]);
        expect(Math.abs(w / h - 1150 / 1500)).toBeLessThan(0.02);
        const { min } = await readRegion(page, await resultSrc(page), [0, 0, 0.06, 0.06]); // 最左上角的字還在
        expect(min).toBeLessThan(90);
        expect(errors).toEqual([]);
    });
}
