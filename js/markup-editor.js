// 「遮蓋個資 / 浮水印」編輯畫面：全螢幕，套用後才會改到結果
import { runAfterConfirm, showNotice } from './ui.js';
import { createEmptyMarkup, drawWatermark, fillBoxes, hasMarkup, renderMarkup } from './markup.js';
import { loadImageFromDataUrl } from './pdf-export.js';

const STAGE_MARGIN = 30;   // 影像四周留白，貼邊的區塊才拉得到控制點
const HANDLE_OFFSET = 13;  // 控制點放在區塊外側，手指才不會擋住內容
const HANDLE_REACH = 24;   // 控制點的觸控範圍
const MIN_BOX_SIZE = 8;    // 比這小視為點按，不是拖曳（畫面像素）
const MAX_ZOOM = 8;
const TAP_REACH = 12;      // 點在文字旁邊這麼近也算點到（畫面像素）
const WATERMARK_KEY = 'watermark';

const clone = value => JSON.parse(JSON.stringify(value));
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

// onApply({ markup, blob })：blob 為 null 代表沒有任何加註，應還原成原本的結果
// onToggle()：開啟或關閉時呼叫
// 多頁文件一次加浮水印時，用 openForPages() 打開：只有浮水印，套用時交給呼叫端處理每一頁
export function createMarkupEditor({ engine, onApply, onToggle }) {
    const byId = id => document.getElementById(id);
    const panel = byId('markupPanel');
    const stage = byId('markupStage');
    const canvas = byId('markupCanvas');
    const ctx = canvas.getContext('2d');
    const tabs = { redact: byId('markupTabRedact'), watermark: byId('markupTabWatermark') };
    const tools = { redact: byId('markupRedactTools'), watermark: byId('markupWatermarkTools') };
    const undoBtn = byId('markupUndo');
    const deleteBtn = byId('markupDelete');
    const clearBtn = byId('markupClear');
    const applyBtn = byId('markupApply');
    const pagesTitle = byId('markupPagesTitle');
    const textInput = byId('watermarkText');
    const dateInput = byId('watermarkDate');
    const sizeInput = byId('watermarkSize');
    const opacityInput = byId('watermarkOpacity');

    let session = null; // 開啟期間的狀態；null = 已關閉
    let opener = null;

    // ---------- 座標：影像像素 ↔ 畫面 ----------
    function fitView() {
        const { clientWidth, clientHeight } = stage;
        const { naturalWidth, naturalHeight } = session.image;
        const scale = Math.max(0.01, Math.min(
            (clientWidth - STAGE_MARGIN * 2) / naturalWidth,
            (clientHeight - STAGE_MARGIN * 2) / naturalHeight
        ));
        session.fitScale = scale;
        setView(scale, 0, 0);
    }

    // 影像比畫面小時置中，放大後不能移到看不見的地方
    function setView(scale, x, y) {
        const place = (offset, imageSize, stageSize) => {
            const size = imageSize * scale;
            const room = stageSize - STAGE_MARGIN * 2;
            return size <= room ? (stageSize - size) / 2 : clamp(offset, stageSize - STAGE_MARGIN - size, STAGE_MARGIN);
        };
        session.view = {
            scale,
            x: place(x, session.image.naturalWidth, stage.clientWidth),
            y: place(y, session.image.naturalHeight, stage.clientHeight)
        };
        requestDraw();
    }

    // 以畫面上的 anchor 為中心縮放，並讓它移到 target
    function zoomAround(view, scale, anchor, target = anchor) {
        const next = clamp(scale, session.fitScale, session.fitScale * MAX_ZOOM);
        const ratio = next / view.scale;
        setView(next, target.x - (anchor.x - view.x) * ratio, target.y - (anchor.y - view.y) * ratio);
    }

    function stagePoint(e) {
        const rect = canvas.getBoundingClientRect();
        return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }

    function toImage({ x, y }) {
        const { view, image } = session;
        return {
            x: clamp((x - view.x) / view.scale, 0, image.naturalWidth),
            y: clamp((y - view.y) / view.scale, 0, image.naturalHeight)
        };
    }

    // 選取區塊的兩個控制點：左上、右下
    function getHandles(box) {
        const { scale, x, y } = session.view;
        return {
            start: { x: x + box.x * scale - HANDLE_OFFSET, y: y + box.y * scale - HANDLE_OFFSET },
            end: { x: x + (box.x + box.w) * scale + HANDLE_OFFSET, y: y + (box.y + box.h) * scale + HANDLE_OFFSET }
        };
    }

    // ---------- 繪製 ----------
    let drawQueued = false;
    function requestDraw() {
        if (drawQueued) return;
        drawQueued = true;
        requestAnimationFrame(() => {
            drawQueued = false;
            if (session) draw();
        });
    }

    function draw() {
        const dpr = window.devicePixelRatio || 1;
        const width = Math.round(stage.clientWidth * dpr), height = Math.round(stage.clientHeight * dpr);
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
        const { image, view, markup, selected, gesture } = session;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, width, height);
        ctx.setTransform(dpr * view.scale, 0, 0, dpr * view.scale, dpr * view.x, dpr * view.y);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(image, 0, 0);
        drawWatermark(ctx, image.naturalWidth, image.naturalHeight, markup.watermark);
        const active = markup.boxes[selected];
        if (session.mode === 'redact') {
            // 淡淡標出點一下就能遮蓋的文字
            ctx.fillStyle = 'rgba(255, 176, 32, 0.22)';
            session.textRegions.filter(region => !isCovered(region)).forEach(({ x, y, w, h }) => ctx.fillRect(x, y, w, h));
        }
        fillBoxes(ctx, markup.boxes.filter(box => box !== active));
        if (!active) return;

        // 拖曳中半透明，看得到底下要遮的內容
        ctx.globalAlpha = gesture ? 0.6 : 1;
        fillBoxes(ctx, [active]);
        ctx.globalAlpha = 1;
        if (session.mode !== 'redact') return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.strokeStyle = '#ffb020';
        ctx.lineWidth = 2;
        ctx.strokeRect(view.x + active.x * view.scale, view.y + active.y * view.scale, active.w * view.scale, active.h * view.scale);
        for (const { x, y } of Object.values(getHandles(active))) {
            ctx.beginPath();
            ctx.arc(x, y, 9, 0, Math.PI * 2);
            ctx.fillStyle = '#ffb020';
            ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.stroke();
        }
    }

    function updateButtons() {
        const { history, markup, selected } = session;
        undoBtn.disabled = history.length === 0;
        clearBtn.disabled = markup.boxes.length === 0;
        deleteBtn.disabled = !markup.boxes[selected];
    }

    // ---------- 遮蓋區塊 ----------
    function selectBox(index) {
        session.selected = index;
        updateButtons();
        requestDraw();
    }

    function changeBoxes(boxes, selected = -1) {
        session.history.push(session.markup.boxes);
        session.markup.boxes = boxes;
        selectBox(selected);
    }

    function undo() {
        if (!session.history.length) return;
        session.markup.boxes = session.history.pop();
        selectBox(-1);
    }

    function deleteSelected() {
        const { markup, selected } = session;
        if (markup.boxes[selected]) changeBoxes(markup.boxes.filter((_, i) => i !== selected));
    }

    // ---------- 點一下文字就遮蓋 ----------
    // 文字的中心已經在某個黑框裡
    function isCovered({ x, y, w, h }) {
        const cx = x + w / 2, cy = y + h / 2;
        return session.markup.boxes.some(box => cx >= box.x && cx <= box.x + box.w && cy >= box.y && cy <= box.y + box.h);
    }

    // 找文字要花一點時間，等畫面出現後再做；找不到或失敗時仍然可以用拖曳的。
    // 過程中不改提示文字：行數一變，圖片就會在手指底下移動
    function findText() {
        const current = session;
        delete stage.dataset.textRegions;
        setTimeout(async () => {
            if (session !== current) return;
            try {
                current.textRegions = await engine.findText(current.image);
            } catch (err) {
                console.warn('找不到文字位置', err);
            }
            if (session !== current) return;
            stage.dataset.textRegions = current.textRegions.length;
            requestDraw();
        }, 50);
    }

    // 點到的文字；重疊時選範圍最小的
    function findTextAt({ x, y }) {
        const reach = TAP_REACH / session.view.scale;
        return session.textRegions
            .filter(region => !isCovered(region))
            .map((region) => {
                const dx = Math.max(region.x - x, 0, x - region.x - region.w);
                const dy = Math.max(region.y - y, 0, y - region.y - region.h);
                return { region, distance: Math.hypot(dx, dy) };
            })
            .filter(({ distance }) => distance <= reach)
            .sort((a, b) => a.distance - b.distance || a.region.w * a.region.h - b.region.w * b.region.h)[0]?.region;
    }

    // ---------- 手勢 ----------
    // 一指：畫新的區塊、移動或縮放選取的區塊（浮水印頁為平移）；兩指：放大與平移
    const pointers = new Map();

    function startGesture(point) {
        const { mode, markup, selected, view } = session;
        if (mode !== 'redact') return { type: 'pan', from: point, view };
        const before = markup.boxes;
        const active = before[selected];
        const start = toImage(point);
        if (active) {
            const near = Object.entries(getHandles(active))
                .map(([handle, p]) => ({ handle, distance: Math.hypot(p.x - point.x, p.y - point.y) }))
                .sort((a, b) => a.distance - b.distance)[0];
            if (near.distance <= HANDLE_REACH) return { type: near.handle, start, before, index: selected };
        }
        const inside = box => start.x >= box.x && start.x <= box.x + box.w && start.y >= box.y && start.y <= box.y + box.h;
        // 重疊時優先選目前選取的，其次是最上層（最後畫的）
        const index = active && inside(active) ? selected : before.map(inside).lastIndexOf(true);
        if (index >= 0) return { type: 'move', start, before, index };
        return { type: 'draw', start, before, index: before.length };
    }

    function updateBox(gesture, point) {
        const { image, view } = session;
        const now = toImage(point);
        const dx = now.x - gesture.start.x, dy = now.y - gesture.start.y;
        const origin = gesture.before[gesture.index];
        const min = MIN_BOX_SIZE / view.scale;
        let box;
        if (gesture.type === 'draw') {
            box = {
                x: Math.min(gesture.start.x, now.x), y: Math.min(gesture.start.y, now.y),
                w: Math.abs(dx), h: Math.abs(dy)
            };
        } else if (gesture.type === 'move') {
            box = {
                ...origin,
                x: clamp(origin.x + dx, 0, image.naturalWidth - origin.w),
                y: clamp(origin.y + dy, 0, image.naturalHeight - origin.h)
            };
        } else {
            let left = origin.x, top = origin.y, right = origin.x + origin.w, bottom = origin.y + origin.h;
            if (gesture.type === 'start') {
                left = clamp(left + dx, 0, Math.max(0, right - min));
                top = clamp(top + dy, 0, Math.max(0, bottom - min));
            } else {
                right = clamp(right + dx, Math.min(left + min, image.naturalWidth), image.naturalWidth);
                bottom = clamp(bottom + dy, Math.min(top + min, image.naturalHeight), image.naturalHeight);
            }
            box = { x: left, y: top, w: right - left, h: bottom - top };
        }
        session.markup.boxes = [...gesture.before.slice(0, gesture.index), box, ...gesture.before.slice(gesture.index + 1)];
        session.selected = gesture.index;
        gesture.moved = true;
        requestDraw();
    }

    // 放棄進行中的手勢，還原成手勢開始前的樣子
    function cancelGesture() {
        const { gesture } = session;
        session.gesture = null;
        if (gesture?.before && gesture.moved) {
            session.markup.boxes = gesture.before;
            session.selected = gesture.type === 'draw' ? -1 : gesture.index;
        }
        updateButtons();
        requestDraw();
    }

    function finishGesture() {
        const { gesture, markup, view } = session;
        if (!gesture?.before) {
            session.gesture = null;
            return;
        }
        const box = markup.boxes[gesture.index];
        // 手指點按時會稍微滑動，移動很小仍算點按。控制點在黑框外側，可能剛好壓在別的文字上
        const isTap = gesture.type === 'draw'
            ? !gesture.moved || (box.w * view.scale < MIN_BOX_SIZE && box.h * view.scale < MIN_BOX_SIZE)
            : gesture.type !== 'move' && !gesture.moved;
        if (isTap) {
            const text = findTextAt(gesture.start);
            cancelGesture();
            if (text) changeBoxes([...session.markup.boxes, { ...text }], session.markup.boxes.length);
            else if (gesture.type === 'draw') selectBox(-1); // 點空白處 = 取消選取
            return;
        }
        // 太細的長條是誤觸，留著也看不清楚
        if (gesture.type === 'draw' && Math.min(box.w, box.h) * view.scale < MIN_BOX_SIZE / 2) {
            cancelGesture();
            return;
        }
        session.gesture = null;
        if (gesture.moved) session.history.push(gesture.before);
        selectBox(gesture.index);
    }

    function startPinch() {
        const [a, b] = [...pointers.values()];
        session.gesture = {
            type: 'pinch',
            view: session.view,
            distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
            center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
        };
    }

    canvas.addEventListener('pointerdown', (e) => {
        if (!session || (e.pointerType === 'mouse' && e.button !== 0)) return;
        e.preventDefault();
        document.activeElement?.blur?.(); // 收起手機鍵盤
        canvas.setPointerCapture?.(e.pointerId);
        pointers.set(e.pointerId, stagePoint(e));
        if (pointers.size === 1) {
            session.gesture = startGesture(stagePoint(e));
        } else if (pointers.size === 2) {
            cancelGesture();
            startPinch();
        }
    });

    canvas.addEventListener('pointermove', (e) => {
        if (!session || !pointers.has(e.pointerId)) return;
        const point = stagePoint(e);
        pointers.set(e.pointerId, point);
        const { gesture } = session;
        if (!gesture) return;
        if (gesture.type === 'pinch') {
            const [a, b] = [...pointers.values()];
            const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
            zoomAround(gesture.view, gesture.view.scale * Math.hypot(a.x - b.x, a.y - b.y) / gesture.distance, gesture.center, center);
        } else if (gesture.type === 'pan') {
            setView(gesture.view.scale, gesture.view.x + point.x - gesture.from.x, gesture.view.y + point.y - gesture.from.y);
        } else {
            updateBox(gesture, point);
        }
    });

    function releasePointer(e, cancelled) {
        if (!pointers.delete(e.pointerId) || !session) return;
        if (session.gesture?.type === 'pinch') session.gesture = null; // 剩下的那一指不接著畫
        else if (cancelled) cancelGesture();
        else if (pointers.size === 0) finishGesture();
        requestDraw();
    }
    canvas.addEventListener('pointerup', e => releasePointer(e, false));
    canvas.addEventListener('pointercancel', e => releasePointer(e, true));

    canvas.addEventListener('wheel', (e) => {
        if (!session) return;
        e.preventDefault();
        zoomAround(session.view, session.view.scale * Math.exp(-e.deltaY * 0.002), stagePoint(e));
    }, { passive: false });

    // ---------- 浮水印 ----------
    function readWatermark() {
        session.markup.watermark = {
            text: textInput.value,
            date: dateInput.checked,
            size: Number(sizeInput.value),
            opacity: Number(opacityInput.value)
        };
        requestDraw();
    }

    function showWatermark({ text, date, size, opacity }) {
        textInput.value = text;
        dateInput.checked = date;
        sizeInput.value = size;
        opacityInput.value = opacity;
    }

    // 上次用的浮水印（只存在這支手機的瀏覽器裡）：正反面通常要用一樣的
    function loadLastWatermark() {
        const defaults = createEmptyMarkup().watermark;
        try {
            const saved = JSON.parse(localStorage.getItem(WATERMARK_KEY));
            return typeof saved?.text === 'string' ? { ...defaults, ...saved } : defaults;
        } catch (_) {
            return defaults;
        }
    }

    function saveLastWatermark(watermark) {
        try {
            localStorage.setItem(WATERMARK_KEY, JSON.stringify(watermark));
        } catch (_) {}
    }

    [textInput, dateInput, sizeInput, opacityInput].forEach(input => input.addEventListener('input', () => {
        if (session) readWatermark();
    }));
    textInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) textInput.blur();
    });
    byId('watermarkPurposes').addEventListener('click', (e) => {
        const purpose = e.target.closest('button')?.dataset.purpose;
        if (purpose === undefined || !session) return;
        textInput.value = purpose && `僅供${purpose}使用`;
        readWatermark();
    });

    // ---------- 開啟 / 關閉 ----------
    function setMode(mode) {
        session.mode = mode;
        for (const key of Object.keys(tabs)) {
            tabs[key].setAttribute('aria-selected', String(key === mode));
            tools[key].classList.toggle('is-hidden', key !== mode);
        }
        // 第一次切到浮水印時帶入上次的設定
        if (mode === 'watermark' && !session.watermarkShown) {
            session.watermarkShown = true;
            if (!session.markup.watermark.text) {
                showWatermark(loadLastWatermark());
                readWatermark();
            }
        }
        fitView(); // 兩頁的工具列高度不同
    }

    // mode: 'redact' | 'watermark'
    // pages：{ count, apply(watermark, { onProgress, isCancelled }) }，只有多頁一次加浮水印時才有
    async function open(mode, imageUrl, markup, pages = null) {
        if (session) return;
        const image = await loadImageFromDataUrl(imageUrl);
        if (session) return;
        opener = document.activeElement;
        pointers.clear();
        session = {
            image,
            pages,
            original: JSON.stringify(markup),
            markup: clone(markup),
            history: [],
            textRegions: [],
            selected: -1,
            gesture: null
        };
        applyBtn.disabled = false;
        applyBtn.textContent = pages?.count > 1 ? `套用到全部 ${pages.count} 頁` : '套用';
        pagesTitle.textContent = pages ? `浮水印：全部 ${pages.count} 頁` : '';
        pagesTitle.classList.toggle('is-hidden', !pages);
        byId('markupTabs').classList.toggle('is-hidden', !!pages);
        showWatermark(markup.watermark);
        panel.classList.remove('is-hidden');
        document.body.classList.add('markup-open');
        setMode(mode);
        updateButtons();
        if (!pages) findText();
        (pages ? pagesTitle : tabs[mode]).focus({ preventScroll: true });
        onToggle();
    }

    function close() {
        if (!session) return;
        session = null;
        panel.classList.add('is-hidden');
        document.body.classList.remove('markup-open');
        opener?.focus?.({ preventScroll: true });
        onToggle();
    }

    // 有沒有使用者自己做的修改；自動帶入的上次浮水印不算
    function isDirty() {
        const before = JSON.parse(session.original);
        const { boxes, watermark } = session.markup;
        if (JSON.stringify(boxes) !== JSON.stringify(before.boxes)) return true;
        if (!before.watermark.text && JSON.stringify(watermark) === JSON.stringify(loadLastWatermark())) return false;
        return (!!watermark.text.trim() || !!before.watermark.text)
            && JSON.stringify(watermark) !== JSON.stringify(before.watermark);
    }

    // 放棄修改並關閉；要先問使用者時回傳 false
    function requestClose() {
        if (!session) return true;
        if (session.isApplying) { // 正在處理每一頁：停下來，頁面都維持原樣
            close();
            return true;
        }
        const what = session.pages ? '浮水印' : '遮蓋和浮水印';
        return runAfterConfirm(isDirty() ? { message: `剛才的${what}還沒套用，離開就會放棄。`, confirm: '放棄修改', cancel: '繼續編輯' } : null, close);
    }

    applyBtn.addEventListener('click', async () => {
        const current = session;
        if (!current) return;
        if (current.gesture) cancelGesture();
        const markup = clone(current.markup);
        markup.watermark.text = markup.watermark.text.trim();
        if (current.pages) return applyToPages(current, markup.watermark);
        if (JSON.stringify(markup) === current.original) {
            close();
            return;
        }
        applyBtn.disabled = true;
        try {
            const blob = hasMarkup(markup) ? await renderMarkup(current.image, markup) : null;
            if (session !== current) return; // 輸出途中已取消
            await onApply({ markup, blob });
            if (markup.watermark.text) saveLastWatermark(markup.watermark);
            if (session === current) close();
        } catch (err) {
            console.error('套用遮蓋與浮水印失敗', err);
            showNotice('套用失敗，請再試一次。');
        } finally {
            applyBtn.disabled = false;
        }
    });

    async function applyToPages(current, watermark) {
        applyBtn.disabled = true;
        current.isApplying = true;
        const isCancelled = () => session !== current;
        try {
            await current.pages.apply(watermark, {
                isCancelled,
                onProgress: (done) => { applyBtn.textContent = `處理中 ${done}／${current.pages.count}`; }
            });
            if (isCancelled()) return;
            if (watermark.text) saveLastWatermark(watermark);
            close();
        } catch (err) {
            console.error('套用浮水印失敗', err);
            if (isCancelled()) return;
            current.isApplying = false;
            applyBtn.disabled = false;
            applyBtn.textContent = '再試一次';
            showNotice('套用失敗，每一頁都維持原樣。請再試一次。');
        }
    }

    byId('markupCancel').addEventListener('click', requestClose);
    tabs.redact.addEventListener('click', () => session && setMode('redact'));
    tabs.watermark.addEventListener('click', () => session && setMode('watermark'));
    undoBtn.addEventListener('click', () => session && undo());
    deleteBtn.addEventListener('click', () => session && deleteSelected());
    clearBtn.addEventListener('click', () => session && changeBoxes([]));

    document.addEventListener('keydown', (e) => {
        if (!session || session.mode !== 'redact' || e.target === textInput) return;
        if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault();
            deleteSelected();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
            e.preventDefault();
            undo();
        }
    });

    window.addEventListener('resize', () => {
        // 鍵盤彈出也會觸發；手勢進行中不要重排
        if (session && !session.gesture) fitView();
    });

    const openForPages = (imageUrl, markup, pages) => open('watermark', imageUrl, markup, pages);

    return { open, openForPages, close, requestClose, isOpen: () => !!session };
}
