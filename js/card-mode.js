import { isCardShaped } from './pdf-export.js';
import { makeImageButton, runAfterConfirm } from './ui.js';

// 證件正反面模式：引導使用者先掃正面、再掃反面，最後排在同一張 A4。
// 兩面分開存放，不會和「多頁文件」混在一起。
//
// - pickPhoto(source, side)：打開相機或相簿，source 是 'camera' | 'gallery'；side 是要重拍的那一面，沒有是 null
// - onView(index)：點了某一面的圖片，放大檢視
// - onStart() / onExit()：進入或離開時切換畫面
// - 匯出由呼叫端處理，完成後呼叫 markExported()
// - onChange(sides, details)：掃好的內容有變，讓呼叫端暫存；沒有需要留的內容時 sides 是空陣列。
//   暫存的內容用 restore(sides, details) 還原
export const SIDE_NAMES = ['正面', '反面'];

export function createCardMode({ pickPhoto, onView, onStart, onExit, onChange }) {
    const byId = id => document.getElementById(id);
    const card = byId('cardModeCard');
    const slots = [...card.querySelectorAll('.card-side')].map(element => ({
        element,
        image: element.querySelector('img'),
        button: element.querySelector('button')
    }));

    let active = false;
    let sides;     // [正面, 反面]：{ dataUrl, width, height, source } 或 null。source 用來重新調整，暫存還原的沒有
    let replacing; // 正在重拍或重新調整哪一面；null = 接著掃還沒有的那一面
    let source;    // 上一次用相機還是相簿
    let frontOnly; // 使用者選了不用反面
    let exported;
    let watermark; // 上一面用的浮水印，下一面自動沿用

    function reset() {
        sides = [null, null];
        replacing = null;
        source = 'camera';
        frontOnly = false;
        exported = false;
        watermark = null;
    }
    reset();

    const getSides = () => sides.filter(Boolean);
    const hasUnsaved = () => active && getSides().length > 0 && !exported;
    const notifyChange = () => onChange(hasUnsaved() ? getSides() : [], { source, frontOnly, watermark });
    // 現在要掃的是哪一面；都有了是 -1
    const getCurrentSide = () => replacing ?? sides.indexOf(null);

    function getHint() {
        if (exported) return '✅ 已經匯出。換下一張證件請按「再掃一組」。';
        if (!sides[0]) return '第 1 步：把證件的正面朝上，放在平整、顏色不同的桌面上。';
        if (sides[1]) return '兩面會排在同一張 A4：上正面、下反面。列印時選「實際大小」就是影本。';
        return frontOnly ? '正面會以實際大小放在 A4 上。' : '第 2 步：正面好了，把證件翻面，接著掃反面。';
    }

    function render() {
        document.body.classList.toggle('card-mode', active);
        if (!active) return;
        const ready = !!sides[1] || (!!sides[0] && frontOnly);
        const nextName = SIDE_NAMES[sides.indexOf(null)];
        byId('cardModeHint').textContent = getHint();
        slots.forEach(({ element, image, button }, i) => {
            const side = sides[i];
            element.classList.toggle('is-filled', !!side);
            element.classList.toggle('is-current', !ready && i === sides.indexOf(null));
            if (side) image.src = side.dataUrl;
            else image.removeAttribute('src');
            button.classList.toggle('is-hidden', !side && !ready); // 還沒掃的那一面用下面的大按鈕
            button.textContent = !side ? '補拍' : source === 'camera' ? '重拍' : '重選';
            button.setAttribute('aria-label', button.textContent + SIDE_NAMES[i]);
        });
        const notCards = SIDE_NAMES.filter((_, i) => sides[i] && !isCardShaped(sides[i]));
        const warning = byId('cardModeWarning');
        warning.textContent = notCards.length ? `⚠️ ${notCards.join('和')}不像證件或名片的比例，會縮小到卡片大小。抓錯的話，點圖片重新調整。` : '';
        warning.style.display = notCards.length ? 'block' : 'none';
        byId('cardCapture').classList.toggle('is-hidden', ready);
        byId('cardExport').classList.toggle('is-hidden', !ready);
        byId('cardCameraLabel').textContent = `拍攝${nextName}`;
        byId('cardGalleryBtn').textContent = sides[0] ? `🖼️ 從相簿選${nextName}` : '🖼️ 從相簿選（可一次選兩張）';
        byId('cardFrontOnlyBtn').classList.toggle('is-hidden', !sides[0]);
        byId('cardSwapBtn').classList.toggle('is-hidden', !sides[1]);
    }

    function pick(nextSource, side = null) {
        source = nextSource;
        replacing = side;
        pickPhoto(source, sides[side] ?? null);
    }

    function start() {
        reset();
        active = true;
        notifyChange();
        onStart();
    }

    function restore(savedSides, details) {
        reset();
        active = true;
        sides = [savedSides[0], savedSides[1] || null];
        ({ source = source, frontOnly = frontOnly, watermark = watermark } = details);
        onStart(); // 暫存裡已經有同樣的內容，不用再存一次
    }

    const getDiscardConfirmation = confirm => (hasUnsaved()
        ? { message: '掃好的證件還沒儲存或分享，離開就沒了。', confirm, cancel: '留在這裡' } : null);

    function exit() {
        reset();
        active = false;
        notifyChange();
        render();
        onExit();
    }
    // 要先問使用者時回傳 false
    const requestExit = () => runAfterConfirm(getDiscardConfirmation('放棄並離開'), exit);

    byId('btnCardMode').addEventListener('click', start);
    byId('cardExitBtn').addEventListener('click', requestExit);
    byId('cardCameraBtn').addEventListener('click', () => pick('camera'));
    byId('cardGalleryBtn').addEventListener('click', () => pick('gallery'));
    slots.forEach(({ button, image }, i) => {
        button.addEventListener('click', () => pick(source, i));
        makeImageButton(image, () => onView(i));
    });
    byId('cardFrontOnlyBtn').addEventListener('click', () => {
        frontOnly = true;
        notifyChange();
        render();
    });
    byId('cardSwapBtn').addEventListener('click', () => {
        sides.reverse();
        exported = false;
        notifyChange();
        render();
    });
    byId('cardRestartBtn').addEventListener('click', () => {
        runAfterConfirm(getDiscardConfirmation('放棄，再掃一組'), start);
    });

    return {
        isActive: () => active,
        start,
        render,
        requestExit,
        restore,
        hasUnsaved,
        getCurrentSide,
        getSides,
        // 相簿最多可以選幾張
        getOpenCount: () => (replacing === null ? sides.filter(side => !side).length : 1),
        retakeSide: (nextSource, index) => pick(nextSource, index),
        startReplacing: (index) => { replacing = index; },
        cancelReplacing: () => { replacing = null; },
        getWatermark: () => watermark,
        setCurrentSide(side, usedWatermark) {
            sides[getCurrentSide()] = side;
            replacing = null;
            exported = false;
            watermark = usedWatermark;
            notifyChange();
        },
        // 目前這一面完成後，還要掃哪一面；沒有是 -1
        getNextSide: () => (frontOnly ? -1 : sides.findIndex((side, i) => !side && i !== getCurrentSide())),
        // 這一面完成後要直接打開相機拍下一面嗎
        shouldContinueWithCamera: () => source === 'camera' && !frontOnly && sides.includes(null),
        // exportedSides：匯出途中又換過照片時，新的還沒匯出
        markExported(exportedSides) {
            if (exportedSides.length !== getSides().length || exportedSides.some((side, i) => side !== getSides()[i])) return;
            exported = true;
            notifyChange();
            render();
        }
    };
}
