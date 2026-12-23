import { test, expect } from '@playwright/test';
import { openApp } from './helpers.js';
import { SCENES, drawScene } from './scenes.js';

// 四個角都要在照片對角線的 1% 以內（1500 × 2000 的照片約 25 像素）
const MAX_ERROR = 0.01;

test.beforeEach(({ page }) => openApp(page));

for (const scene of SCENES) {
    test(`自動抓邊：${scene.name}`, async ({ page }) => {
        const { error, found } = await page.evaluate(async ({ scene, source }) => {
            const { canvas, quad } = new Function(`return ${source}`)()(scene);
            const { detectDocument } = await import('/js/detection/document-detector.js');
            const result = await detectDocument(window.cv, canvas, { targetHeight: 800, methods: ['contour', 'line', 'ransac'] });
            if (!result) return { found: false };
            const distances = quad.map(([x, y]) => Math.min(...result.quad.map(p => Math.hypot(p.x - x, p.y - y))));
            return { found: true, error: Math.max(...distances) / Math.hypot(canvas.width, canvas.height) };
        }, { scene, source: drawScene.toString() });
        expect(found, '沒有找到文件').toBe(true);
        expect(error).toBeLessThan(MAX_ERROR);
    });
}

test('自動抓邊：只有桌面時不會亂框', async ({ page }) => {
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
