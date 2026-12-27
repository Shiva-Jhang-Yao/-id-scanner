import { expect } from '@playwright/test';

// 正面拍攝的證件：1000 × 631 像素，在 1600 × 1200 的深色桌面上
export const CARD = { width: 1600, height: 1200, quad: [[300, 280], [1300, 280], [1300, 911], [300, 911]] };

export const DATE = (() => {
    const now = new Date();
    return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
})();

// 記錄瀏覽器內建的視窗（App 都用自己的視窗，所以不應該出現）；頁面有未處理的錯誤時讓測試失敗
export function watchPage(page) {
    const dialogs = [], errors = [];
    page.on('dialog', async (dialog) => {
        dialogs.push(dialog.message());
        await dialog.accept();
    });
    page.on('pageerror', error => errors.push(String(error)));
    return { dialogs, errors };
}

// 回答 App 的視窗：確認內容後按下按鈕，視窗要關掉
export async function answerDialog(page, message, button) {
    const dialog = page.locator('#choiceDialog');
    await expect(dialog.locator('#choiceMessage')).toContainText(message);
    await dialog.getByRole('button', { name: button, exact: true }).click();
}

export async function openApp(page, url = '/') {
    await page.goto(url);
    await waitForEngine(page);
}

export async function waitForEngine(page) {
    await expect(page.locator('#processBtn')).toBeEnabled({ timeout: 40_000 });
}

// App 的影像引擎在背景執行；要在頁面裡直接測試影像處理的函式時，另外載入一份到 window.cv
export async function loadCv(page) {
    await page.addScriptTag({ url: '/vendor/opencv-4.8.0.js' });
    await page.waitForFunction(() => window.cv?.Mat, null, { timeout: 40_000 });
}

// 產生照片：桌面上放一份文件，角點由 quad 指定（順時針，從左上開始）
export async function createPhoto(page, { width, height, quad, desk = '#40444c', paper = '#f0f0ee', text = 'NAME 12345' } = CARD) {
    const base64 = await page.evaluate(async (o) => {
        const canvas = document.createElement('canvas');
        canvas.width = o.width;
        canvas.height = o.height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = o.desk;
        ctx.fillRect(0, 0, o.width, o.height);
        ctx.fillStyle = o.paper;
        ctx.beginPath();
        o.quad.forEach(([x, y]) => ctx.lineTo(x, y));
        ctx.fill();
        ctx.fillStyle = '#222';
        ctx.font = '70px sans-serif';
        ctx.fillText(o.text, o.quad[0][0] + 80, o.quad[0][1] + 150);
        return canvas.toDataURL('image/jpeg', 0.95).split(',')[1];
    }, { width, height, quad, desk, paper, text });
    return Buffer.from(base64, 'base64');
}

export async function loadPhoto(page, buffer) {
    await page.evaluate(() => { document.getElementById('imageAnalysisTitle').textContent = ''; });
    await page.setInputFiles('#galleryInput', { name: 'photo.jpg', mimeType: 'image/jpeg', buffer });
    await page.waitForFunction(() => document.getElementById('imageAnalysisTitle').textContent === '分析完成', null, { timeout: 40_000 });
}

// 照片上的位置（照片像素）→ 編輯頁上的畫面座標
export async function photoToScreen(page, [x, y], { width, height } = CARD) {
    const box = await page.locator('#canvas').boundingBox();
    return [box.x + x / width * box.width, box.y + y / height * box.height];
}

export const tapPhoto = async (page, point, size) => page.mouse.click(...await photoToScreen(page, point, size));

export async function crop(page) {
    await page.click('#processBtn');
    await expect(page.locator('#resultCard')).toBeVisible({ timeout: 40_000 });
}

export async function scan(page, photo = CARD) {
    await loadPhoto(page, await createPhoto(page, photo));
    await crop(page);
}

export const resultSrc = page => page.locator('#resultImage').getAttribute('src');

// 讀取圖片某一塊的顏色範圍；區域以 0~1 的比例表示
export function readRegion(page, src, [left, top, right, bottom]) {
    return page.evaluate(async ({ src, left, top, right, bottom }) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        const canvas = document.createElement('canvas');
        const w = canvas.width = image.naturalWidth, h = canvas.height = image.naturalHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const x = Math.round(left * w), y = Math.round(top * h);
        const { data } = ctx.getImageData(x, y, Math.max(1, Math.round(right * w) - x), Math.max(1, Math.round(bottom * h) - y));
        let min = 255, max = 0;
        for (let i = 0; i < data.length; i++) {
            if (i % 4 === 3) continue;
            min = Math.min(min, data[i]);
            max = Math.max(max, data[i]);
        }
        return { width: w, height: h, min, max };
    }, { src, left, top, right, bottom });
}

// 調整畫面 → 匯出畫面；已經在匯出畫面時不用做任何事
export async function toExport(page) {
    if (await page.locator('#exportCard').isVisible()) return;
    await page.click('#toExportBtn');
    await expect(page.locator('#exportCard')).toBeVisible();
}

// 取好檔名（選用）再加入多頁
export async function addPage(page, fileName) {
    await toExport(page);
    if (fileName) await page.fill('#resultFileName', fileName);
    await page.click('#addToPdfBtn');
}

// 目前的畫面不用捲動，按鈕也都夠大、沒有超出畫面；回傳有問題的項目
export function findLayoutProblems(page) {
    return page.evaluate(() => {
        const problems = [];
        const { scrollHeight, scrollWidth } = document.documentElement;
        if (scrollHeight > innerHeight || scrollWidth > innerWidth) problems.push(`整頁 ${scrollWidth} × ${scrollHeight}`);
        const isShown = el => el.offsetWidth > 0 && getComputedStyle(el).visibility === 'visible';
        const screens = [...document.querySelectorAll('.modal-panel, .sheet.visible, main > .card')].filter(isShown);
        const screen = screens.find(el => el.matches('.modal-panel')) || screens.find(el => el.matches('.sheet')) || screens[0];
        const name = el => el.id || el.className || el.textContent.trim();
        if (screen.scrollHeight > screen.clientHeight + 1) problems.push(`${name(screen)} 需要捲動`);
        const area = screen.getBoundingClientRect();
        for (const el of screen.querySelectorAll('button, input[type="text"], select, img, canvas, h2')) {
            if (!isShown(el) || el.closest('.preview-gallery')) continue; // 縮圖區可以捲動
            const { left, top, right, bottom } = el.getBoundingClientRect();
            if (left < area.left - 1 || top < area.top - 1 || right > area.right + 1 || bottom > area.bottom + 1) problems.push(`${name(el)} 超出畫面`);
            if (el.tagName === 'BUTTON' && (right - left < 44 || bottom - top < 44 || el.scrollWidth > el.clientWidth + 1)) problems.push(`${name(el)} 太小`);
        }
        return problems;
    });
}

export async function saveAs(page, format) {
    await toExport(page);
    await page.click(`[data-format="${format}"]`);
    await page.click('#saveBtn');
}

export async function download(page, action) {
    const [file] = await Promise.all([page.waitForEvent('download'), action()]);
    return file;
}

// 影像在遮蓋畫面上的位置（未放大時）；回傳把 0~1 比例換成畫面座標的函式
async function markupPosition(page) {
    await expect(page.locator('#markupPanel')).toBeVisible();
    const area = await page.evaluate(() => {
        const margin = 30; // 與 markup-editor.js 的 STAGE_MARGIN 相同
        const stage = document.getElementById('markupStage').getBoundingClientRect();
        const { naturalWidth, naturalHeight } = document.getElementById('resultImage');
        const scale = Math.min((stage.width - margin * 2) / naturalWidth, (stage.height - margin * 2) / naturalHeight);
        const width = naturalWidth * scale, height = naturalHeight * scale;
        return { x: stage.left + (stage.width - width) / 2, y: stage.top + (stage.height - height) / 2, width, height };
    });
    return ([x, y]) => [area.x + x * area.width, area.y + y * area.height];
}

// 點一下；先等 App 找出文字的位置
export async function tapOnMarkup(page, point) {
    const at = await markupPosition(page);
    await expect(page.locator('#markupStage')).toHaveAttribute('data-text-regions', /\d/);
    await page.mouse.click(...at(point));
}

// 拖曳；座標是影像的 0~1 比例，可以超出影像
export async function dragOnMarkup(page, from, to) {
    const at = await markupPosition(page);
    await page.mouse.move(...at(from));
    await page.mouse.down();
    await page.mouse.move(...at(to), { steps: 5 });
    await page.mouse.up();
}

export async function applyMarkup(page) {
    const before = await resultSrc(page);
    await page.click('#markupApply');
    await expect(page.locator('#markupPanel')).toBeHidden();
    // 比較結果而不是內容，失敗時才不會印出整張圖片
    await expect.poll(async () => await resultSrc(page) !== before).toBe(true);
}

// 手機裡實際暫存了什麼。name：'id-scanner' 是多頁文件，'id-scanner-card' 是證件正反面
const readDraft = (page, name) => page.evaluate(name => new Promise((resolve, reject) => {
    const open = indexedDB.open(name);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
        const store = open.result.transaction('draft').objectStore('draft');
        const keys = store.getAllKeys(), meta = store.get('meta');
        store.transaction.oncomplete = () => {
            open.result.close();
            resolve({ entries: keys.result.length, pages: meta.result?.order.length ?? 0 });
        };
    };
}), name);
export const expectDraft = (page, expected, name = 'id-scanner') => expect.poll(() => readDraft(page, name)).toEqual(expected);
export const EMPTY_DRAFT = { entries: 0, pages: 0 };
