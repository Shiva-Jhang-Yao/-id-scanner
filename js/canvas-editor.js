import { createAppState } from './state.js';
import {
    askChoice, askConfirm, closeChoice, dismissToastAction, hideStatusPanel, isChoiceOpen, makeImageButton,
    runAfterConfirm, setStatusPanel, showNotice, showToast, waitForPaint
} from './ui.js';
import { prepareImageFile } from './image-loader.js';
import { getJsPdfConstructor, loadImageFromDataUrl, isCardShaped, createA4Pdf, createCardSheetPdf } from './pdf-export.js';
import { detectAspectRatio, getCutOffSides } from './aspect-ratio.js';
import { disposeCvResources } from './detection/opencv.js';
import { detectDocument, snapCorner } from './detection/document-detector.js';
import './image-filters.js';
import { createFilterControls } from './filter-controls.js';
import { createDraftStore } from './draft-store.js';
import { compressImage, compressImages, createQualityPicker, getDataUrlBytes } from './export-quality.js';
import { estimateBlurSigma } from './sharpness.js';
import { createShortcuts } from './shortcuts.js';
import { createBackNavigation } from './navigation.js';
import { createEmptyMarkup, getWatermarkLabel, hasMarkup, renderMarkup, rotateImage, rotateMarkup } from './markup.js';
import { createMarkupEditor } from './markup-editor.js';
import { buildFileName, getDateSuffix } from './file-name.js';
import { createCardMode, SIDE_NAMES } from './card-mode.js';

export function initScannerApp() {
    // ==========================================
    // 1. DOM 元素綁定與初始化
    // ==========================================
    const cameraInput = document.getElementById('cameraInput');
    const galleryInput = document.getElementById('galleryInput');
    const btnCamera = document.getElementById('btnCamera');
    const btnGallery = document.getElementById('btnGallery');
    const uploadCard = document.getElementById('uploadCard');
    const editorCard = document.getElementById('editorCard');
    const canvas = document.getElementById('canvas');
    const ctx = canvas.getContext('2d');
    const processBtn = document.getElementById('processBtn');
    // resetBtn 已移除 (主畫面不再有濾鏡重置按鈕)
    const loading = document.getElementById('loading');
    const imagePrepStatus = document.getElementById('imagePrepStatus');
    const imagePrepTitle = document.getElementById('imagePrepTitle');
    const imagePrepMessage = document.getElementById('imagePrepMessage');
    const imageAnalysisStatus = document.getElementById('imageAnalysisStatus');
    const imageAnalysisTitle = document.getElementById('imageAnalysisTitle');
    const imageAnalysisMessage = document.getElementById('imageAnalysisMessage');
    const engineStatus = document.getElementById('cvLoading');
    const engineStatusText = document.getElementById('engineStatusText');
    const saveBtn = document.getElementById('saveBtn');
    const addToPdfBtn = document.getElementById('addToPdfBtn');
    const shareBtn = document.getElementById('shareBtn');
    const reeditBtn = document.getElementById('reeditBtn');
    const btnRotate = document.getElementById('btnRotate');
    const floatingControls = document.getElementById('floatingControls');
    const openFiltersBtn = document.getElementById('openFiltersBtn');
    const closeFiltersBtn = document.getElementById('closeFiltersBtn');
    const pdfCart = document.getElementById('pdfCart');
    const pdfPageCount = document.getElementById('pdfPageCount');
    const btnClearPdfCart = document.getElementById('btnClearPdfCart');
    const btnGenerateMultiPdf = document.getElementById('btnGenerateMultiPdf');
    const btnPreviewPdfCart = document.getElementById('btnPreviewPdfCart');
    const pdfPreviewActions = document.getElementById('pdfPreviewActions');
    const pdfPreviewModal = document.getElementById('pdfPreviewModal');
    const btnClosePreview = document.getElementById('btnClosePreview');
    const pdfPreviewGallery = document.getElementById('pdfPreviewGallery');
    const pdfPreviewEmpty = document.getElementById('pdfPreviewEmpty');
    const btnRetake = document.getElementById('btnRetake');
    const btnUndo = document.getElementById('btnUndo');
    const btnRedo = document.getElementById('btnRedo');
    const uploadButtons = [...document.querySelectorAll('#uploadCard button, #cardModeCard button')];

    // 吸附力道 UI 控制
    const autoSnapCheckbox = document.getElementById('autoSnap');
    const snapStrengthContainer = document.getElementById('snapStrengthContainer');
    const snapStrengthSlider = document.getElementById('snapStrength');
    const snapStrengthValue = document.getElementById('snapStrengthValue');

    const strengthTextMap = { 1: '最弱', 2: '弱', 3: '中', 4: '強', 5: '最強' };

    function updateSnapUI() {
        const isChecked = autoSnapCheckbox.checked;
        snapStrengthContainer.style.opacity = isChecked ? '1' : '0';
        snapStrengthContainer.style.pointerEvents = isChecked ? 'auto' : 'none';
        snapStrengthValue.textContent = strengthTextMap[snapStrengthSlider.value];
    }

    autoSnapCheckbox.addEventListener('change', updateSnapUI);
    snapStrengthSlider.addEventListener('input', () => {
        snapStrengthValue.textContent = strengthTextMap[snapStrengthSlider.value];
    });
    updateSnapUI(); // 初始化

    // 分段式按鈕群組：點選任一顆演算法即刻套用，省掉「下拉 → 完成」的多餘一步
    let currentDetectionAlgo = 'auto';
    function getCurrentDetectionAlgo() {
        return currentDetectionAlgo || 'auto';
    }
    const detectionAlgoGroup = document.getElementById('detectionAlgo');
    if (detectionAlgoGroup) {
        const algoButtons = Array.from(detectionAlgoGroup.querySelectorAll('.algo-btn'));
        algoButtons.forEach(btn => {
            btn.addEventListener('click', async () => {
                const algo = btn.dataset.algo || 'auto';
                // 若已有手動微調，切換前先跟使用者確認
                if (pointsDirty && algo !== currentDetectionAlgo) {
                    const proceed = await askConfirm({ message: '換個方式抓邊，會蓋掉你剛才調整的位置。', confirm: '重新抓邊', cancel: '保留我的調整' });
                    if (!proceed) return;
                }
                algoButtons.forEach(b => {
                    const isActive = b === btn;
                    b.classList.toggle('is-active', isActive);
                    b.setAttribute('aria-checked', String(isActive));
                });
                currentDetectionAlgo = algo;
                if (!imageObj.width) return;
                setImageAnalysisStatus('正在重新偵測', `改用「${btn.textContent}」重新抓邊。`);
                await waitForPaint();
                const ok = await runDetectionByAlgo(algo);
                if (ok) {
                    pointsDirty = false;
                    savePointsState();
                    setDetectionFailed(false);
                    finishImageAnalysisStatus('已重新抓邊。');
                } else {
                    finishImageAnalysisStatus('這個方式找不到明顯的邊緣，範圍沒有改變。可以試試其他方式，或直接拖曳角點。');
                }
            });
        });
    }

    for (const [button, input] of [[btnCamera, cameraInput], [btnGallery, galleryInput]]) {
        button.addEventListener('click', async () => {
            if (await chooseDocumentForNextPage()) input.click();
        });
    }

    function setImagePrepStatus(title, message) {
        setStatusPanel(imagePrepStatus, imagePrepTitle, imagePrepMessage, title, message);
        uploadButtons.forEach(button => { button.disabled = true; });
    }

    function hideImagePrepStatus() {
        hideStatusPanel(imagePrepStatus);
        uploadButtons.forEach(button => { button.disabled = false; });
    }

    let analysisHideTimer = null;
    function setImageAnalysisStatus(title, message, state = 'loading') {
        clearTimeout(analysisHideTimer); // 上一則訊息的計時不要關掉這一則
        setStatusPanel(imageAnalysisStatus, imageAnalysisTitle, imageAnalysisMessage, title, message, state);
    }

    function hideImageAnalysisStatus() {
        hideStatusPanel(imageAnalysisStatus);
    }

    function finishImageAnalysisStatus(message) {
        setImageAnalysisStatus('分析完成', message, 'done');
        analysisHideTimer = setTimeout(hideImageAnalysisStatus, 1200);
    }

    // ==========================================
    // 2. 全域狀態變數 (Global State)
    // ==========================================
    const state = createAppState();
    const shortcuts = createShortcuts(); // 會改網址，要在建立返回鍵的紀錄之前

    // 平常掃好的會暫存在手機裡；存不進去時要讓使用者知道，網頁被關掉就沒了
    function warnDraftFailed(err) {
        const reason = err?.name === 'QuotaExceededError' ? '手機空間不足，' : '';
        showNotice(`${reason}掃好的沒辦法暫存。請先匯出，匯出前不要關掉 App。`);
    }

    // 證件正反面模式：和一般掃描用同樣的裁切和調整畫面，掃好的兩面另外存放
    let nameBeforeCardMode = '';
    const cardDraft = createDraftStore('id-scanner-card', { onSaveFailed: warnDraftFailed });
    // 選照片：usePhotos 收到選好的照片；不指定就是掃描新的一張。每次打開都重新設定，取消後才不會用到上次的
    let nextPick = {}, usePhotos = null;
    const getPhotoInput = source => (source === 'camera' ? cameraInput : galleryInput);
    function pickPhotos(source, { onPick, multiple }) {
        nextPick = { onPick, multiple };
        getPhotoInput(source).click();
    }
    for (const input of [cameraInput, galleryInput]) {
        input.addEventListener('click', () => {
            const { onPick = null, multiple = true } = nextPick;
            nextPick = {};
            usePhotos = onPick;
            galleryInput.multiple = multiple;
        });
    }
    const cardMode = createCardMode({
        pickPhoto: (source, side) => pickPhotos(source, {
            multiple: !side,
            onPick: (files, options) => {
                if (side?.source) { // 和原本那一面用同樣的濾鏡；裁切後會提醒遮蓋已經清除
                    filterControls.setState(side.source.filters);
                    resultMarkup = side.source.markup;
                } else if (side) { // 重新開啟後不知道有沒有遮蓋過
                    showToast('如果原本有遮蓋，要重新加上');
                }
                return openPhotos(files, options);
            }
        }),
        onView: index => openResultViewer(cardMode.getSides()[index].dataUrl, undefined, index),
        onStart: () => {
            if (!document.body.classList.contains('card-mode')) nameBeforeCardMode = customFileName;
            setCustomFileName('');
            filterControls.reset();
            goHome();
        },
        onExit: () => {
            setCustomFileName(nameBeforeCardMode); // 還給還沒匯出的多頁文件
            goHome();
        },
        // 濾鏡一起存，之後補掃反面才會和正面一致
        onChange: (sides, details) => cardDraft.save(sides.map(side => side.dataUrl), {
            ...details,
            sizes: sides.map(({ width, height }) => ({ width, height })),
            filters: filterControls.getState()
        })
    });
    for (const input of [cameraInput, galleryInput]) {
        input.addEventListener('cancel', () => cardMode.cancelReplacing());
    }

    // 多頁連續拍：加入一頁後自動打開相機。沒有再拍就是拍完了，顯示多頁預覽，方便確認和匯出
    let isShootingPages = false;
    cameraInput.addEventListener('click', () => { isShootingPages = false; });
    cameraInput.addEventListener('cancel', () => {
        if (isShootingPages && currentView() === 'home' && state.pdfPages.length) setPreviewOpen(true);
        isShootingPages = false;
    });

    // 右上角 badge：只在有多頁時出現；點按 badge 開合動作選單
    const pdfBadgeToggle = document.getElementById('pdfBadgeToggle');
    const pdfBadgeMenu = document.getElementById('pdfBadgeMenu');
    function closePdfBadgeMenu() {
        if (!pdfBadgeMenu) return;
        pdfBadgeMenu.classList.remove('is-open');
        pdfBadgeMenu.setAttribute('aria-hidden', 'true');
    }
    function openPdfBadgeMenu() {
        if (!pdfBadgeMenu) return;
        pdfBadgeMenu.classList.add('is-open');
        pdfBadgeMenu.setAttribute('aria-hidden', 'false');
    }
    if (pdfBadgeToggle && pdfBadgeMenu) {
        // 單擊：直接開預覽；長按 500ms：開匯出/清空選單
        let holdTimer = null;
        let longPressed = false;
        pdfBadgeToggle.addEventListener('pointerdown', (e) => {
            e.stopPropagation();
            longPressed = false;
            holdTimer = setTimeout(() => {
                longPressed = true;
                openPdfBadgeMenu();
                try { navigator.vibrate?.(20); } catch (_) {}
            }, 500);
        });
        const cancelHold = () => {
            if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
        };
        ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => pdfBadgeToggle.addEventListener(ev, cancelHold));
        pdfBadgeToggle.addEventListener('click', (e) => {
            e.stopPropagation();
            if (longPressed) return; // 長按已開選單，這次不觸發預覽
            // 點一下即開預覽（最常用的動作）
            document.getElementById('btnPreviewPdfCart')?.click();
        });
        pdfBadgeToggle.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            openPdfBadgeMenu();
        });
        pdfBadgeMenu.addEventListener('click', (e) => {
            if (e.target.closest('button')) closePdfBadgeMenu();
        });
        document.addEventListener('click', (e) => {
            if (!pdfCart.contains(e.target)) closePdfBadgeMenu();
        });
    }

    let pagesExported = false;
    let exportedFileName = '';
    let appendToExported = false; // 已經選了「接在上一份後面」，加入這一頁時不要再問

    // 每一頁怎麼做出來的（照片、裁切範圍、濾鏡、遮蓋…），之後才能重新調整：頁面 → 來源。
    // 只留在記憶體裡、不暫存，因為原本的照片沒有遮蓋。
    // 重新開啟後還原的頁面沒有照片（file），只能加浮水印；已經有浮水印的（isBaked）不能更換
    const pageSources = new Map();
    let documentWatermark = null; // 一次套用到每一頁的浮水印；之後加進這份文件的頁面也會加上

    function setPages(pages) {
        state.pdfPages = pages;
        if (!pages.length) documentWatermark = null;
        [...pageSources.keys()].filter(page => !pages.includes(page)).forEach(page => pageSources.delete(page));
        pdfPageCount.textContent = pages.length;
        pdfBadgeToggle.setAttribute('aria-label', `多頁文件 ${pages.length} 頁`);
        updatePdfCartVisibility();
        saveDraft();
    }

    // 還沒匯出的頁面暫存在手機裡；已經匯出過的不留
    const draft = createDraftStore('id-scanner', { onSaveFailed: warnDraftFailed });
    const saveDraft = () => draft.save(pagesExported ? [] : state.pdfPages, {
        filters: filterControls.getState(),
        documentWatermark,
        watermarks: state.pdfPages.map(page => pageSources.get(page)?.markup.watermark)
    });
    const askRestore = (message, label) => askChoice(`${message}還沒匯出，要繼續嗎？圖片只暫存在這支手機；超過 24 小時，下次開啟時會自動刪除。`, [
        { value: 'restore', label },
        { value: 'delete', label: '刪除，重新開始' }
    ], { canCancel: false });

    // 沒有明確選擇刪除，就保留
    async function restorePagesDraft() {
        const { pages, details } = await draft.load();
        if (!pages.length) return;
        const choice = await askRestore(`上次有 ${pages.length} 頁`, `繼續上次的 ${pages.length} 頁`);
        if (choice === 'delete') return saveDraft();
        if (currentView() === 'home') filterControls.restore(details.filters);
        pages.forEach((page, i) => {
            const watermark = details.watermarks?.[i] || createEmptyMarkup().watermark;
            pageSources.set(page, { original: { dataUrl: page }, turns: 0, markup: { boxes: [], watermark }, isBaked: !!watermark.text });
        });
        documentWatermark = details.documentWatermark || documentWatermark;
        setPages([...pages, ...state.pdfPages]);
        updateQueueBar();
    }
    async function restoreCardDraft() {
        const { pages, details } = await cardDraft.load();
        if (!pages.length) return;
        const choice = await askRestore(`上次掃好的證件${pages.length === 2 ? '正反面' : '正面'}`, '繼續上次的證件');
        if (choice === 'delete') return cardDraft.save([]);
        if (currentView() !== 'home') return; // 已經開始處理別的照片，不要打斷；下次開啟再問
        cardMode.restore(pages.map((dataUrl, i) => ({ dataUrl, ...details.sizes[i] })), details);
        filterControls.restore(details.filters);
    }

    // 正在累積同一份多頁文件
    const isAddingToDocument = () => state.pdfPages.length > 0 && (!pagesExported || appendToExported);

    // 多頁文件匯出後又要加新的一頁：可能是同一份的下一頁，也可能是另一個人的證件。
    // 不能自己猜，否則不同人的證件會混進同一個檔案。使用者取消時回傳 false
    async function chooseDocumentForNextPage() {
        if (cardMode.isActive() || !pagesExported || appendToExported || state.pdfPages.length === 0) return true;
        const choice = await askChoice(`上一份文件（${state.pdfPages.length} 頁）已經匯出。接下來這張是？`, [
            { value: 'new', label: '開始新的一份' },
            { value: 'append', label: '接在上一份後面' }
        ]);
        if (choice === 'new') {
            dismissToastAction();
            pagesExported = false;
            setPages([]);
            if (customFileName === exportedFileName) setCustomFileName(''); // 匯出後才改的名稱是給新的這份用的
        }
        appendToExported = choice === 'append';
        return choice !== null;
    }

    function hasUnsavedResult() {
        return ['result', 'export'].includes(currentView()) && !resultSaved;
    }

    // 已經匯出或暫存好的頁面，重新載入也不會遺失
    const hasUnsavedPages = () => state.pdfPages.length > 0 && !pagesExported && !draft.isSaved(state.pdfPages);
    const hasUnsavedCard = () => cardMode.hasUnsaved() && !cardDraft.isSaved(cardMode.getSides().map(side => side.dataUrl));

    // 重新載入頁面會遺失的內容；沒有則回傳空字串
    function getUnsavedWork() {
        const items = [];
        if (hasUnsavedPages()) items.push(`已加入的 ${state.pdfPages.length} 頁文件`);
        if (hasUnsavedCard()) items.push('還沒儲存的證件正反面');
        if (hasUnsavedResult()) items.push('目前這張還沒保存的結果');
        if (queue.waiting.length) items.push(`還沒處理的 ${queue.waiting.length} 張照片`);
        return items.join('、');
    }

    // 關閉或重新整理前提醒；文字由瀏覽器決定，不能自訂。
    let unloadWarningEnabled = true;
    window.addEventListener('beforeunload', (e) => {
        if (!unloadWarningEnabled || (!hasUnsavedPages() && !hasUnsavedCard() && !hasUnsavedResult() && !queue.waiting.length)) return;
        e.preventDefault();
        e.returnValue = ''; // 舊版瀏覽器需要
    });
    // 使用者已經在 App 內確認過要重新載入（例如套用更新），不要再問第二次
    function disableUnloadWarning() {
        unloadWarningEnabled = false;
    }

    function updatePdfCartVisibility() {
        const shouldShow = state.pdfPages.length > 0 && ['home', 'export'].includes(currentView()) && !cardMode.isActive();
        pdfCart.classList.toggle('is-hidden', !shouldShow);
        if (!shouldShow) closePdfBadgeMenu();
    }

    // ---------- 畫面切換 ----------
    // 一個畫面只做一件事：'home' → 'editor' 裁切 → 'result' 調整 → 'export' 匯出
    const VIEWS = ['home', 'editor', 'result', 'export'];
    let view = 'home';
    const currentView = () => view;

    function showView(nextView) {
        view = nextView;
        cardMode.render();
        const isCard = cardMode.isActive();
        for (const [id, visible] of [
            ['uploadCard', view === 'home' && !isCard],
            ['cardModeCard', view === 'home' && isCard],
            ['editorCard', view === 'editor'],
            ['resultCard', view === 'result'],
            ['exportCard', view === 'export']
        ]) document.getElementById(id).classList.toggle('is-hidden', !visible);
        VIEWS.forEach(name => document.body.classList.toggle(`${name}-active`, name === view));
        setOpenSheet(null);
        closeResultViewer();
        setPreviewOpen(false);
        dismissToastAction();
        closeChoice();
        updatePdfCartVisibility();
        updateQueueBar();
        syncBackNavigation();
    }

    // 下方的面板：null | 'filters'（調整）| 'advanced'（裁切）
    let openSheet = null;
    const sheets = { filters: floatingControls, advanced: document.getElementById('advancedPanel') };
    function setOpenSheet(name) {
        openSheet = name;
        if (name) { // 只留下照片，不要被其他東西擋住
            hideSnapToast();
            hideMagnifier();
            selectHandle();
        }
        for (const [key, sheet] of Object.entries(sheets)) sheet.classList.toggle('visible', key === name);
        document.body.classList.toggle('controls-visible', !!name);
        updateSheetHeight();
        syncBackNavigation();
    }

    // 照片剛好用掉面板上方的空間
    function updateSheetHeight() {
        if (openSheet) document.documentElement.style.setProperty('--open-sheet-height', `${sheets[openSheet].offsetHeight}px`);
    }
    window.addEventListener('resize', updateSheetHeight);

    function setPreviewOpen(open) {
        if (open) renderPdfPreview();
        pdfPreviewModal.style.display = open ? 'block' : 'none';
        document.body.classList.toggle('preview-open', open);
        document.body.style.overflow = open ? 'hidden' : ''; // 防止預覽時背景網頁跟著滾動
        syncBackNavigation();
    }

    const isPreviewOpen = () => pdfPreviewModal.style.display === 'block';

    // ---------- 放大檢視結果 ----------
    // 放大到剛好放得下的 2.5 倍，用手指滑動查看；at 是點到的位置（0~1），放大後仍在畫面中間。
    // 多頁文件和證件的縮圖很小，所以先顯示整頁，再點一下才放大
    const RESULT_ZOOM = 2.5;
    const PAGE_VIEWER_MARGIN = 72; // 整頁顯示時，上下留給按鈕的高度
    const resultViewer = document.getElementById('resultViewer');
    const viewerImage = document.getElementById('resultViewerImage');
    let viewerPage = null; // 正在看第幾頁或證件的哪一面（從 0 開始）；null = 目前的結果
    let viewerZoomed = false;
    function setViewerZoom(zoomed, at = { x: 0.5, y: 0.5 }) {
        const { naturalWidth, naturalHeight } = viewerImage;
        const { clientWidth, clientHeight } = resultViewer;
        const margin = viewerPage === null ? 0 : PAGE_VIEWER_MARGIN;
        const fit = Math.min(clientWidth / naturalWidth, (clientHeight - margin * 2) / naturalHeight);
        const scale = zoomed ? fit * RESULT_ZOOM : fit;
        const width = naturalWidth * scale, height = naturalHeight * scale;
        viewerZoomed = zoomed;
        viewerImage.style.width = `${width}px`;
        viewerImage.style.height = `${height}px`;
        viewerImage.classList.toggle('is-fit', !zoomed);
        resultViewer.scrollTo(at.x * width - resultViewer.clientWidth / 2, at.y * height - resultViewer.clientHeight / 2);
    }
    async function openResultViewer(src, at, page = null) {
        viewerPage = page;
        viewerImage.src = src;
        const pages = page === null ? [] : getDocumentPages();
        viewerImage.alt = page === null ? '放大的裁切結果 (點一下關閉)' : `${pages[page].name} (點一下放大或還原)`;
        document.getElementById('pageViewerBar').classList.toggle('is-hidden', page === null);
        if (page !== null) {
            const { source, name, unit } = pages[page];
            document.getElementById('editPageBtn').classList.toggle('is-hidden', !source);
            document.getElementById('pageViewerText').textContent = cardMode.isActive() ? name : `${page + 1}／${pages.length} 頁`;
            viewerPrevBtn.disabled = page === 0;
            viewerNextBtn.disabled = page === pages.length - 1;
            viewerPrevBtn.setAttribute('aria-label', `上一${unit}`);
            viewerNextBtn.setAttribute('aria-label', `下一${unit}`);
        }
        resultViewer.classList.remove('is-hidden');
        syncBackNavigation();
        await viewerImage.decode().catch(() => {});
        if (isResultViewerOpen() && viewerImage.getAttribute('src') === src) setViewerZoom(page === null, at);
    }
    // 上一頁、下一頁：按按鈕，或在顯示整頁時左右滑
    const viewerPrevBtn = document.getElementById('viewerPrevBtn'), viewerNextBtn = document.getElementById('viewerNextBtn');
    function turnViewerPage(delta) {
        const index = viewerPage + delta, page = getDocumentPages()[index];
        if (page) openResultViewer(page.dataUrl, undefined, index);
    }
    viewerPrevBtn.addEventListener('click', () => turnViewerPage(-1));
    viewerNextBtn.addEventListener('click', () => turnViewerPage(1));
    let swipeStart = null;
    resultViewer.addEventListener('touchstart', ({ touches }) => {
        swipeStart = viewerPage !== null && !viewerZoomed && touches.length === 1 ? { x: touches[0].clientX, y: touches[0].clientY } : null;
    }, { passive: true });
    resultViewer.addEventListener('touchend', ({ changedTouches: [touch] }) => {
        if (!swipeStart) return;
        const dx = touch.clientX - swipeStart.x, dy = touch.clientY - swipeStart.y;
        swipeStart = null;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) turnViewerPage(dx < 0 ? 1 : -1);
    });

    function closeResultViewer() {
        resultViewer.classList.add('is-hidden');
        viewerImage.removeAttribute('src');
        syncBackNavigation();
    }
    window.addEventListener('resize', () => {
        if (isResultViewerOpen() && viewerImage.naturalWidth) setViewerZoom(viewerZoomed);
    });
    const isResultViewerOpen = () => !resultViewer.classList.contains('is-hidden');

    // 關閉最上層的面板；沒有打開的面板時回傳 false
    function closeTopPanel() {
        if (isResultViewerOpen()) closeResultViewer(); // 可能是從多頁預覽打開的，所以先關
        else if (isPreviewOpen()) setPreviewOpen(false);
        else if (openSheet) setOpenSheet(null);
        else return false;
        return true;
    }

    function hasOpenPanel() {
        return markupEditor.isOpen()
            || isPreviewOpen()
            || isResultViewerOpen()
            || !!openSheet;
    }

    // ---------- 檔名 ----------
    // 匯出畫面與多頁預覽共用同一個名稱；只存在記憶體裡，因為可能含有姓名
    const fileNameFields = ['result', 'pages', 'card'].map(key => ({
        input: document.getElementById(`${key}FileName`),
        suffix: document.getElementById(`${key}FileNameSuffix`)
    }));
    let customFileName = '';
    function setCustomFileName(name) {
        customFileName = name;
        for (const { input, suffix } of fileNameFields) {
            if (input.value !== name) input.value = name; // 輸入法選字中不要重設內容
            suffix.textContent = getDateSuffix(name);
        }
    }
    // 掃描另一份文件時清空，避免存成上一份的名稱；還有多頁沒處理完時，視為同一份文件的下一頁
    function resetFileNameForNextDocument() {
        if (state.pdfPages.length === 0 && !cardMode.isActive()) setCustomFileName('');
    }
    fileNameFields.forEach(({ input }) => {
        input.addEventListener('input', () => setCustomFileName(input.value));
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.isComposing) input.blur(); // 收起手機鍵盤
        });
    });
    setCustomFileName('');

    // keepQueue：只是換下一張照片，不是真的離開
    function goHome({ keepQueue = false } = {}) {
        cancelProcessing();
        imageLoadId++;
        prepareId++;
        hideImagePrepStatus();
        hideImageAnalysisStatus();
        if (!keepQueue) {
            queue = { total: 0, waiting: [], fromCamera: false };
            appendToExported = false;
        }
        endPageEdit();
        cardMode.cancelReplacing();
        resetFileNameForNextDocument();
        cleanResult = null; // 沒有遮蓋的版本不要留著
        exportImage.removeAttribute('src');
        resultMarkup = createEmptyMarkup();
        showView('home');
    }

    // 離開裁切畫面，回到首頁。要先問使用者時回傳 false
    function leaveEditor() {
        const { length } = queue.waiting;
        const confirmation = length
            ? { message: `還有 ${length} 張選好的照片沒處理，返回首頁就要重新選取。`, confirm: '放棄，回首頁', cancel: '繼續處理' }
            : pointsDirty ? { message: '返回首頁會放棄這張照片和目前的調整。', confirm: '放棄這張', cancel: '繼續調整' } : null;
        return runAfterConfirm(confirmation, goHome);
    }

    // ---------- 重新調整多頁文件的某一頁、證件的某一面 ----------
    // 用原本的照片和設定打開調整畫面，按「更新」才會換掉

    // 目前文件的每一頁；證件模式是正面、反面。source 是怎麼做出來的，沒有就不能重新調整
    const getDocumentPages = () => (cardMode.isActive()
        ? cardMode.getSides().map(({ dataUrl, source }, i) => ({ dataUrl, source, name: SIDE_NAMES[i], unit: '面' }))
        : state.pdfPages.map((dataUrl, i) => ({ dataUrl, source: pageSources.get(dataUrl)?.file && pageSources.get(dataUrl), name: `第 ${i + 1} 頁`, unit: '頁' })));

    let editingPage = null; // { index, page, unit, source, isLoaded, previous }：previous 是打開前的濾鏡和比例

    const getPageSource = () => ({
        file: state.currentFile,
        imageInfo: state.sourceImageInfo,
        points: points.map(point => ({ ...point })),
        ratio: aspectRatioSelect.value,
        filters: appliedFilters,
        original: cleanResult.original,
        turns: resultTurns,
        markup: resultMarkup
    });

    // 要離開目前這張去處理別頁：還有沒保存的內容時先確認。what：要做的事
    function leaveCurrentPhoto(what, action) {
        if (queue.waiting.length) return showNotice(`還有 ${queue.waiting.length} 張選好的照片沒處理，請先處理完，再${what}。`);
        runAfterConfirm(hasUnsavedResult()
            ? { message: `目前這張還沒儲存、分享或加入多頁，${what}就沒了。`, confirm: '放棄目前這張', cancel: '先不要' } : null, action);
    }
    const editPage = index => leaveCurrentPhoto('重新調整別頁', () => startPageEdit(index));

    // 重拍某一頁：新照片裁切、調整好，按「更新」才會換掉那一頁，位置不變
    const retakePage = index => leaveCurrentPhoto('重拍別頁', async () => {
        const { dataUrl: page, source: details, name } = getDocumentPages()[index];
        const isCard = cardMode.isActive();
        // 重新開啟後的頁面不知道有沒有遮蓋過，也要提醒，才不會漏掉
        const note = !details ? '\n如果原本有遮蓋，要重新加上。' : details.markup.boxes.length ? '\n原本的遮蓋要重新加上。' : '';
        const source = await askPhotoSource(`重拍${name}。按「${isCard ? '完成' : '更新'}」之前，原本的${isCard ? name : '頁面'}都還在。${note}`);
        if (source && isCard) cardMode.retakeSide(source, index);
        else if (source) pickPhotos(source, { multiple: false, onPick: files => startPageRetake(page, files.slice(0, 1)) });
    });

    // 在多頁預覽裡加頁：一定是接在這份文件後面，不用再問是不是同一份
    const addPages = () => leaveCurrentPhoto('加頁', async () => {
        const source = await askPhotoSource(`加在第 ${state.pdfPages.length} 頁後面。`);
        if (source) {
            pickPhotos(source, {
                onPick: (files, options) => {
                    goHome();
                    appendToExported = true;
                    return openPhotos(files, { ...options, fromPreview: true });
                }
            });
        }
    });

    const askPhotoSource = message => askChoice(message, [
        { value: 'camera', label: '📸 拍照' },
        { value: 'gallery', label: '🖼️ 從相簿選' }
    ]);

    async function startPageRetake(page, files) {
        const index = state.pdfPages.indexOf(page), source = pageSources.get(page);
        if (index < 0) return;
        goHome();
        editingPage = {
            index, page, unit: '頁', source, isLoaded: true, // 新照片走一般的裁切流程
            previous: { filters: filterControls.getState(), ratio: aspectRatioSelect.value }
        };
        if (source?.file) { // 和原本那一頁用同樣的設定
            filterControls.setState(source.filters);
            aspectRatioSelect.value = source.ratio;
        }
        if (source) resultMarkup = source.markup; // 浮水印沿用，裁切後會提醒遮蓋已經清除
        queue = { total: 1, waiting: files, fromCamera: false };
        await openNextPhoto();
    }

    function startPageEdit(index) {
        const { dataUrl: page, source, name, unit } = getDocumentPages()[index];
        goHome();
        if (cardMode.isActive()) cardMode.startReplacing(index);
        editingPage = {
            index, page, unit, source, isLoaded: false,
            previous: { filters: filterControls.getState(), ratio: aspectRatioSelect.value }
        };
        setImagePrepStatus(`正在開啟${name}`, '正在準備原本的照片。');
        state.currentFile = source.file;
        state.sourceImageInfo = source.imageInfo;
        setImageSourceFromFile(source.file); // 載入後由 showEditingPage() 接手
    }

    async function showEditingPage(isStale) {
        const { source } = editingPage;
        editingPage.isLoaded = true;
        points = source.points.map(point => ({ ...point }));
        pointsHistory = [];
        historyIndex = -1;
        savePointsState();
        allowDeferredAutoDetect = pendingOpenCvAutoDetect = false;
        setDetectionFailed(false);
        selectHandle();
        resetTransform();
        drawCanvas();
        updateSourceQualityNotice();
        state.imageQualityIssues = analyzeImageQuality();
        aspectRatioSelect.value = source.ratio;
        filterControls.setState(source.filters);
        appliedFilters = source.filters;
        try {
            const result = await renderResult(source.original, source.turns, source.markup);
            if (isStale()) return;
            showResult(result);
            setResultSaved(true); // 還沒有修改
            updateMarkupInfo();
            hideImagePrepStatus();
            showView('result');
            updateQualityCheckNotice();
            updateProcessButtonState();
        } catch (err) {
            if (!isStale()) failPageEdit(err);
        }
    }

    function failPageEdit(err) {
        console.error('無法重新調整', err);
        const { unit } = editingPage;
        leavePageEdit();
        showNotice(`原本的照片讀不到了，沒辦法重新調整。這一${unit}還在，要修改請按「重拍」。`);
    }

    // 下一頁要沿用的濾鏡不受影響；調整的就是最後一頁時，才接著用新的
    function endPageEdit({ keepSettings = false } = {}) {
        if (!editingPage) return;
        const { previous } = editingPage;
        editingPage = null;
        if (keepSettings) return;
        filterControls.setState(previous.filters);
        aspectRatioSelect.value = previous.ratio;
        updateRatioLabel();
    }

    // 要先問使用者時回傳 false
    function cancelPageEdit() {
        const isChanged = !resultSaved || (pointsDirty && currentView() === 'editor');
        return runAfterConfirm(isChanged
            ? { message: `這一${editingPage.unit}的修改還沒更新。放棄的話，會維持原樣。`, confirm: '放棄修改', cancel: '繼續編輯' } : null, leavePageEdit);
    }

    // 不修改，回到多頁預覽的那一頁；證件回到正反面的畫面
    function leavePageEdit() {
        const { index } = editingPage;
        goHome();
        if (!cardMode.isActive()) showPageInPreview(index);
    }

    function updateEditedPage(dataUrl) {
        const { index, page } = editingPage;
        const source = getPageSource();
        const at = state.pdfPages[index] === page ? index : state.pdfPages.indexOf(page);
        endPageEdit({ keepSettings: at === state.pdfPages.length - 1 });
        setResultSaved(true);
        goHome();
        pageSources.set(dataUrl, source);
        if (dataUrl !== page) {
            pagesExported = false; // 內容變了，要重新匯出
            setPages(state.pdfPages.map((old, i) => (i === at ? dataUrl : old)));
        }
        showPageInPreview(at);
    }

    function updateEditedSide(side) {
        const { index, page } = editingPage;
        if (side.dataUrl !== page) cardMode.setCurrentSide(side, resultMarkup.watermark);
        endPageEdit({ keepSettings: index === cardMode.getSides().length - 1 });
        setResultSaved(true);
        goHome();
    }

    // 頁數多時，捲到剛才那一頁；縮圖載入前不知道高度
    async function showPageInPreview(index) {
        setPreviewOpen(true);
        const item = pdfPreviewGallery.children[index];
        await Promise.all([...pdfPreviewGallery.querySelectorAll('img')].map(img => img.decode().catch(() => {})));
        item?.scrollIntoView({ block: 'nearest' });
    }

    // ---------- 從相簿一次選好幾張 ----------
    // 一張一張處理：每張都要讓使用者看過裁切範圍，抓錯邊才不會混進文件裡
    let queue = { total: 0, waiting: [], fromCamera: false }; // waiting：還沒開啟的檔案；fromCamera：剛用相機拍的
    const queueBar = document.getElementById('queueBar');
    const btnSkipPhoto = document.getElementById('btnSkipPhoto');
    const quickAddBtn = document.getElementById('quickAddBtn');
    const toExportBtn = document.getElementById('toExportBtn');
    const cardSideDoneBtn = document.getElementById('cardSideDoneBtn');
    const addToPdfLabel = addToPdfBtn.querySelector('span');
    const defaultAddLabel = addToPdfLabel.textContent;
    const getSideName = () => SIDE_NAMES[cardMode.getCurrentSide()];
    const getQueuePosition = () => `第 ${queue.total - queue.waiting.length}／${queue.total} 張`;

    function updateQueueBar() {
        const view = currentView();
        const isCard = cardMode.isActive();
        const position = isCard ? `證件${getSideName()}` : editingPage ? `第 ${editingPage.index + 1} 頁`
            : queue.total > 1 ? getQueuePosition() : '';
        queueBar.classList.toggle('is-hidden', view !== 'editor' || !position);
        btnSkipPhoto.classList.toggle('is-hidden', isCard || !!editingPage);
        btnRetake.textContent = editingPage ? '取消' : '換照片';
        btnRetake.title = editingPage ? '不修改，直接返回' : '回到首頁選另一張照片';
        document.getElementById('queueText').textContent = `${isCard ? '🪪' : '🖼️'} ${position}`;
        for (const [id, title] of [['resultTitle', '調整'], ['exportTitle', '匯出']]) {
            document.getElementById(id).textContent = position ? `${title} · ${position}` : title;
        }
        addToPdfLabel.textContent = queue.waiting.length ? '加入多頁，接著下一張' : queue.fromCamera ? '加入多頁，接著拍' : defaultAddLabel;
        // 正在累積多頁時，調整好就能直接加入，不用每一頁都經過匯出畫面
        const isCollecting = !!editingPage || queue.total > 1 || isAddingToDocument();
        quickAddBtn.classList.toggle('is-hidden', isCard || !isCollecting);
        quickAddBtn.textContent = editingPage ? `✓ 更新${position}`
            : queue.waiting.length ? '加入，接著下一張' : `加入第 ${state.pdfPages.length + 1} 頁${queue.fromCamera ? '，接著拍' : ''}`;
        toExportBtn.classList.toggle('is-hidden', isCard || !!editingPage);
        document.getElementById('cancelEditBtn').classList.toggle('is-hidden', !editingPage);
        toExportBtn.classList.toggle('button-primary', !isCollecting);
        toExportBtn.classList.toggle('button-muted', isCollecting);
        toExportBtn.textContent = isCollecting ? '單獨匯出' : '下一步：匯出 →';
        cardSideDoneBtn.classList.toggle('is-hidden', !isCard);
        if (isCard) {
            const next = SIDE_NAMES[cardMode.getNextSide()];
            cardSideDoneBtn.textContent = editingPage ? `✓ 更新${getSideName()}` : `✓ ${getSideName()}完成${next ? `，接著掃${next}` : ''}`;
        }
    }

    async function openPhotos(files, { fromCamera = false, fromPreview = false } = {}) {
        endPageEdit();
        if (cardMode.isActive()) {
            const count = cardMode.getOpenCount();
            if (!count) return showToast('正反面都有了，要換的話請按「重拍」');
            if (files.length > count) showToast(`只使用前 ${count} 張照片`);
            files = files.slice(0, count);
        }
        queue = { total: files.length, waiting: [...files], fromCamera, fromPreview };
        await openNextPhoto();
    }

    async function openNextPhoto() {
        while (queue.waiting.length) {
            const file = queue.waiting.shift();
            if (await openPhoto(file)) return;
            if (cardMode.isActive()) return goHome(); // 不能跳過，否則反面會被當成正面
        }
        if (editingPage) return leavePageEdit(); // 重拍的照片讀不到
        if (queue.total > 1 || queue.fromPreview) finishPhoto(); // 最後一張讀不到
    }

    // 這張處理完了：接著開下一張；全部完成時顯示多頁預覽，方便確認和匯出
    function finishPhoto() {
        if (queue.waiting.length) {
            goHome({ keepQueue: true });
            openNextPhoto();
            return;
        }
        const showPages = (queue.total > 1 || queue.fromPreview) && state.pdfPages.length > 0 && !cardMode.isActive();
        goHome();
        if (showPages) setPreviewOpen(true);
    }
    btnSkipPhoto.addEventListener('click', finishPhoto);

    function backToEditor() {
        cancelProcessing(); // 換濾鏡換到一半就離開，做好後不要又跳回調整畫面
        showView('editor');
    }

    // ---------- 遮蓋個資 / 浮水印 ----------
    // 保留沒有加註的結果，之後才能修改或移除；只存在記憶體裡
    let cleanResult = null; // { dataUrl, size, turns, original }：original 是還沒旋轉的結果 { dataUrl, size, width, height }
    let resultTurns = 0;    // 順時針轉了幾次 90 度；同一張照片重新裁切時沿用
    let resultMarkup = createEmptyMarkup();
    const markupEditor = createMarkupEditor({
        onToggle: () => syncBackNavigation(),
        onApply: async ({ markup, blob }) => {
            const dataUrl = blob ? await blobToDataURL(blob) : cleanResult.dataUrl;
            resultMarkup = markup;
            document.getElementById('resultImage').src = dataUrl;
            setResultSize(blob ? blob.size : cleanResult.size);
            setResultSaved(false);
            updateMarkupInfo();
        }
    });
    for (const [id, mode] of [['redactBtn', 'redact'], ['watermarkBtn', 'watermark']]) {
        document.getElementById(id).addEventListener('click', () => {
            markupEditor.open(mode, cleanResult.dataUrl, resultMarkup).catch((err) => {
                console.error('無法開啟編輯畫面', err);
                showNotice('無法開啟編輯畫面，請再試一次。');
            });
        });
    }

    // 做出旋轉、加註後的結果，還不會改變畫面。
    // 每次都從還沒旋轉的結果轉，轉幾次畫質都一樣
    async function renderResult(original, turns, markup) {
        const clean = { ...original, turns, original };
        if (turns) {
            const blob = await rotateImage(await loadImageFromDataUrl(original.dataUrl), turns);
            Object.assign(clean, { dataUrl: await blobToDataURL(blob), size: blob.size });
        }
        if (!hasMarkup(markup)) return { clean, markup, shown: clean };
        const blob = await renderMarkup(await loadImageFromDataUrl(clean.dataUrl), markup);
        return { clean, markup, shown: { dataUrl: await blobToDataURL(blob), size: blob.size } };
    }

    function showResult({ clean, markup, shown }) {
        const { turns, original: { width, height } } = clean;
        cleanResult = clean;
        resultTurns = turns;
        resultMarkup = markup;
        document.getElementById('resultImage').src = shown.dataUrl;
        setResultSize(shown.size);
        setResultDimensions(...(turns % 2 ? [height, width] : [width, height]));
        updateResultInfo();
        setResultSaved(false);
    }

    // 處理中不能儲存或編輯，避免拿到舊的內容
    const resultCard = document.getElementById('resultCard');
    function setResultBusy(busy) {
        resultCard.inert = busy;
        resultCard.classList.toggle('is-busy', busy);
    }

    // 遮蓋的位置跟著轉
    async function setResultTurns(turns) {
        const before = cleanResult;
        const { original } = before;
        setResultBusy(true);
        try {
            let markup = resultMarkup;
            for (let turn = before.turns; turn % 4 !== turns; turn++) {
                markup = rotateMarkup(markup, turn % 2 ? original.width : original.height);
            }
            const result = await renderResult(original, turns, markup);
            if (cleanResult === before) showResult(result); // 否則是途中已經離開
        } catch (err) {
            console.error('旋轉失敗', err);
            showNotice('旋轉失敗，請再試一次。');
        } finally {
            setResultBusy(false);
        }
    }
    document.getElementById('rotateResultBtn').addEventListener('click', () => setResultTurns((cleanResult.turns + 1) % 4));

    // wasCleared：重新裁切後位置已經不同，遮蓋不能沿用，一定要讓使用者知道
    function updateMarkupInfo(wasCleared = false) {
        const info = document.getElementById('resultMarkupInfo');
        const applied = [];
        if (resultMarkup.boxes.length) applied.push(`⬛ 已遮蓋 ${resultMarkup.boxes.length} 處`);
        const label = getWatermarkLabel(resultMarkup.watermark);
        if (label) applied.push(`💧 浮水印：${label}`);
        if (wasCleared) applied.unshift(`⚠️ 裁切範圍變了，之前的遮蓋已經清除，需要的話請重新加上。`);
        info.textContent = applied.join('　');
        info.className = `source-quality-note ${wasCleared ? 'warning' : 'ok'}`;
        updateResultInfo();
    }

    // 圖片下方那一排，依重要性只顯示一種：遮蓋和浮水印 → 品質提醒 → 圖片尺寸
    function updateResultInfo() {
        const rows = ['resultMarkupInfo', 'resultQualityInfo', 'resultMeta'].map(id => document.getElementById(id));
        const active = rows.find(row => row.textContent.trim());
        rows.forEach(row => row.classList.toggle('is-hidden', row !== active));
    }

    const syncBackNavigation = createBackNavigation({
        getDepth: () => VIEWS.indexOf(currentView()) + (cardMode.isActive() ? 1 : 0) + (editingPage ? 1 : 0)
            + (hasOpenPanel() ? 1 : 0) + (isPreviewOpen() && (isResultViewerOpen() || markupEditor.isOpen()) ? 1 : 0),
        goBack: () => {
            if (isChoiceOpen()) { // 正在問問題：返回鍵只關掉視窗
                closeChoice();
                return false;
            }
            if (markupEditor.isOpen()) return markupEditor.requestClose();
            if (closeTopPanel()) return true;
            if (editingPage) return cancelPageEdit(); // 直接回到多頁預覽或證件正反面
            if (currentView() === 'export') {
                showView('result');
                return true;
            }
            if (currentView() === 'result') {
                backToEditor();
                return true;
            }
            if (currentView() === 'home') return cardMode.requestExit();
            return leaveEditor();
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || e.isComposing) return; // 輸入法選字時的 Esc 不算
        if (isChoiceOpen()) return; // 瀏覽器會關掉視窗
        e.preventDefault(); // 否則剛打開的確認視窗會被同一次 Esc 關掉
        if (markupEditor.isOpen()) markupEditor.requestClose();
        else closeTopPanel();
    });

    // 可以分享哪些檔案；有些瀏覽器有分享功能，但不支援分享檔案。
    // 有些瀏覽器（例如部分版本的三星瀏覽器）canShare 說可以、實際分享 PDF 卻會拒絕，
    // 只能試過才知道，所以把被拒絕的類型記下來；瀏覽器更新後 (UA 改變) 再重新嘗試
    const SHARE_REFUSED_KEY = 'shareRefused';
    const refusedShareTypes = new Set((() => {
        try {
            const saved = JSON.parse(localStorage.getItem(SHARE_REFUSED_KEY));
            return saved?.browser === navigator.userAgent ? saved.types : [];
        } catch (_) {
            return [];
        }
    })());
    function rememberRefusedShare(type) {
        refusedShareTypes.add(type);
        try {
            localStorage.setItem(SHARE_REFUSED_KEY, JSON.stringify({ browser: navigator.userAgent, types: [...refusedShareTypes] }));
        } catch (_) {}
        updateShareButtons();
    }
    function canShareFileType(name, type) {
        if (refusedShareTypes.has(type)) return false;
        try {
            return !!navigator.canShare?.({ files: [new File(['test'], name, { type })] });
        } catch (_) {
            return false;
        }
    }
    const sharePagesButtons = [document.getElementById('btnSharePdfPages'), document.getElementById('btnShareCardSheet'), document.getElementById('cardShareBtn')];
    let canSharePdf = false;
    // 匯出的檔案格式；記住上次的選擇
    const EXPORT_FORMAT_KEY = 'exportFormat';
    const formatButtons = [...document.querySelectorAll('#exportFormat [data-format]')];
    let exportFormat = 'jpg';
    try {
        if (localStorage.getItem(EXPORT_FORMAT_KEY) === 'pdf') exportFormat = 'pdf';
    } catch (_) {}
    formatButtons.forEach(button => button.addEventListener('click', () => {
        exportFormat = button.dataset.format;
        try {
            localStorage.setItem(EXPORT_FORMAT_KEY, exportFormat);
        } catch (_) {}
        updateShareButtons();
        renderExport();
    }));

    // 檔案大小：匯出畫面直接顯示壓縮後的圖片和大小，看得出小字還清不清楚
    const quality = createQualityPicker({ onChange: () => renderExport() });
    const exportImage = document.getElementById('exportImage');
    async function renderExport() {
        if (currentView() !== 'export') return;
        const source = getResultDataUrl(), name = quality.get();
        if (!exportImage.src) exportImage.src = source;
        const format = exportFormat;
        const dataUrl = await compressImage(source, name, { asJpeg: format === 'jpg' }).catch(() => source);
        if (currentView() !== 'export' || source !== getResultDataUrl() || name !== quality.get() || format !== exportFormat) return; // 又換了
        exportImage.src = dataUrl;
        await exportImage.decode().catch(() => {});
        if (exportImage.src !== dataUrl) return;
        document.getElementById('exportMeta').textContent = `${exportImage.naturalWidth} x ${exportImage.naturalHeight} 像素 · ${formatBytes(getDataUrlBytes(dataUrl))}`;
    }

    function updateShareButtons() {
        canSharePdf = canShareFileType('test.pdf', 'application/pdf');
        const canShare = exportFormat === 'pdf' ? canSharePdf : canShareFileType('test.jpg', 'image/jpeg');
        shareBtn.classList.toggle('is-hidden', !canShare);
        sharePagesButtons.forEach(btn => btn.classList.toggle('is-hidden', !canSharePdf));
        setActiveButton(formatButtons, button => button.dataset.format === exportFormat);
    }
    // 一排只能選一個的按鈕
    function setActiveButton(buttons, isActive) {
        buttons.forEach((button) => {
            button.classList.toggle('is-active', isActive(button));
            button.setAttribute('aria-pressed', String(isActive(button)));
        });
    }
    updateShareButtons();

    let imageObj = new Image();

    function revokeCurrentImageObjectUrl() {
        if (!state.currentImageObjectUrl) return;
        URL.revokeObjectURL(state.currentImageObjectUrl);
        state.currentImageObjectUrl = null;
    }

    function setImageSourceFromFile(file) {
        const nextUrl = URL.createObjectURL(file);
        revokeCurrentImageObjectUrl();
        state.currentImageObjectUrl = nextUrl;
        imageObj.src = nextUrl;
    }

    function setImageSourceFromDataUrl(dataUrl) {
        revokeCurrentImageObjectUrl();
        imageObj.src = dataUrl;
    }

    function formatDimensions(width, height) {
        return `${Math.round(width)} x ${Math.round(height)}`;
    }

    function getSourceImageMaxDimension(originalWidth, originalHeight) {
        const selectedRatio = parseFloat(document.getElementById('aspectRatio').value);
        const deviceMemory = Number(navigator.deviceMemory) || 4;
        const isHighDetailDocument = selectedRatio === 1.414 || selectedRatio === 0;
        const megapixels = (originalWidth * originalHeight) / 1000000;
        const isHighResolutionPhoto = megapixels >= 8;

        if (deviceMemory < 4) {
            return isHighDetailDocument ? 2400 : 2000;
        }

        return (isHighDetailDocument || isHighResolutionPhoto) ? 3000 : 2400;
    }

    function getSourceQualityMessage() {
        if (!state.sourceImageInfo || !state.sourceImageInfo.wasPreScaled) return '';

        return `照片較大，已縮小到 ${formatDimensions(state.sourceImageInfo.workingWidth, state.sourceImageInfo.workingHeight)} 處理。`;
    }

    function updateSourceQualityNotice() {
        const message = getSourceQualityMessage();
        const notice = document.getElementById('sourceImageNotice');
        notice.textContent = message;
        notice.style.display = message ? 'block' : 'none';
    }

    function analyzeImageQuality() {
        if (!imageObj.width || !imageObj.height) return [];

        const issues = [];
        const maxDim = 320;
        const scale = Math.min(maxDim / imageObj.width, maxDim / imageObj.height, 1);
        const width = Math.max(1, Math.round(imageObj.width * scale));
        const height = Math.max(1, Math.round(imageObj.height * scale));
        const sampleCanvas = document.createElement('canvas');
        sampleCanvas.width = width;
        sampleCanvas.height = height;
        const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
        sampleCtx.drawImage(imageObj, 0, 0, width, height);

        const pixels = sampleCtx.getImageData(0, 0, width, height).data;
        let sum = 0;
        let sumSq = 0;
        let veryBright = 0;
        let veryDark = 0;

        for (let i = 0; i < pixels.length; i += 4) {
            const value = pixels[i] * 0.299 + pixels[i + 1] * 0.587 + pixels[i + 2] * 0.114;
            sum += value;
            sumSq += value * value;
            if (value > 245) veryBright++;
            if (value < 10) veryDark++;
        }

        const total = width * height;
        const mean = sum / total;
        const stdDev = Math.sqrt(Math.max(0, sumSq / total - mean * mean));
        const brightRatio = veryBright / total;
        const darkRatio = veryDark / total;

        const blurSigma = estimateBlurSigma(imageObj, imageObj.width, imageObj.height);
        const minSide = Math.min(imageObj.width, imageObj.height);
        const maxSide = Math.max(imageObj.width, imageObj.height);

        if (maxSide < 1200 || minSide < 700) {
            issues.push(`解析度偏低 (${formatDimensions(imageObj.width, imageObj.height)})，細字或 A4 文件可能不清楚。`);
        }
        if (blurSigma !== null && blurSigma >= 3) {
            issues.push('照片明顯偏糊，建議重拍並保持手機穩定。');
        } else if (blurSigma !== null && blurSigma >= 2) {
            issues.push('照片銳利度偏低，若文字很小，建議放大對焦後重拍。');
        }
        if (brightRatio > 0.45 && mean > 210) {
            issues.push('亮部比例過高，若有反光或文字泛白，建議避開強光重拍。');
        }
        if (darkRatio > 0.35 && mean < 70) {
            issues.push('畫面偏暗，建議增加照明後重拍。');
        }
        if (stdDev < 18) {
            issues.push('整體對比偏低，文件邊界或文字可能不容易辨識。');
        }

        return issues;
    }

    function getPolygonArea(poly) {
        if (poly.length !== 4) return 0;
        let area = 0;
        for (let i = 0; i < poly.length; i++) {
            const next = poly[(i + 1) % poly.length];
            area += poly[i].x * next.y - next.x * poly[i].y;
        }
        return Math.abs(area) / 2;
    }

    function orientation(a, b, c) {
        return (b.y - a.y) * (c.x - b.x) - (b.x - a.x) * (c.y - b.y);
    }

    function segmentsIntersect(a, b, c, d) {
        const o1 = orientation(a, b, c);
        const o2 = orientation(a, b, d);
        const o3 = orientation(c, d, a);
        const o4 = orientation(c, d, b);
        return (o1 * o2 < 0) && (o3 * o4 < 0);
    }

    function getCropQualityIssues() {
        if (points.length !== 4 || !imageObj.width || !imageObj.height) return [];

        const issues = [];
        const imageArea = imageObj.width * imageObj.height;
        const cropAreaRatio = getPolygonArea(points) / imageArea;
        const minMargin = Math.min(
            ...points.map(p => Math.min(p.x, p.y, imageObj.width - p.x, imageObj.height - p.y))
        );
        const minMarginRatio = minMargin / Math.max(imageObj.width, imageObj.height);

        if (segmentsIntersect(points[0], points[1], points[2], points[3]) || segmentsIntersect(points[1], points[2], points[3], points[0])) {
            issues.push('裁切框疑似交叉，請重新調整四個角的位置。');
        }
        if (cropAreaRatio < 0.08) {
            issues.push('文件在照片中占比偏小，建議靠近一點重拍以保留細節。');
        } else if (cropAreaRatio > 0.92) {
            issues.push('文件幾乎貼滿照片，邊界可能被裁掉，建議留一點外圍背景。');
        }
        const cutOffSides = getCutOffSides(points, imageObj.width, imageObj.height);
        if (cutOffSides.length && cutOffSides.length < 4) {
            issues.unshift(`文件的${cutOffSides.join('和')}沒有拍完整，建議重拍。`);
        } else if (minMarginRatio < 0.01) {
            issues.push('有角點太靠近照片邊緣，請確認證件四角沒有被拍掉。');
        }

        return issues;
    }

    const aspectRatioSelect = document.getElementById('aspectRatio');

    // 選「自動」時依目前角點判斷；回傳長邊 / 短邊，0 = 自由比例
    function getSelectedAspectRatio() {
        if (aspectRatioSelect.value !== 'auto') return parseFloat(aspectRatioSelect.value);
        return detectAspectRatio(points, imageObj.width, imageObj.height).ratio;
    }

    // 把自動判斷的結果寫在選項和提示上，裁切前就看得到
    function updateRatioLabel() {
        const auto = aspectRatioSelect.querySelector('option[value="auto"]');
        const label = points.length === 4 && imageObj.width
            ? detectAspectRatio(points, imageObj.width, imageObj.height).label : '';
        auto.textContent = label ? `🎯 自動：${label}` : '🎯 自動比例';
        const selected = aspectRatioSelect.selectedOptions[0].textContent.replace(/^\S+ /, '');
        document.getElementById('ratioHint').textContent = `裁切比例：${selected.replace('自動：', '')}`;
    }
    aspectRatioSelect.addEventListener('change', updateRatioLabel);

    let editorIssues = [];
    function updateQualityCheckNotice() {
        updateRatioLabel();
        editorIssues = [...state.imageQualityIssues, ...getCropQualityIssues()];
        document.getElementById('resultQualityInfo').textContent = editorIssues.length ? `⚠️ ${editorIssues.join(' ')}` : '';
        updateResultInfo();
        updateEditorRow();
    }

    // ---------- 照片下方那一排 ----------
    // 選了角點或邊 → 方向鍵；沒抓到邊 → 說明；有品質問題 → 提醒；都沒有 → 操作提示
    const editorRows = Object.fromEntries(['nudgeRow', 'detectFailedNotice', 'qualityCheckNotice', 'editorHint']
        .map(id => [id, document.getElementById(id)]));
    const warningButton = editorRows.qualityCheckNotice;
    let detectionFailed = false;
    function updateEditorRow() {
        const hasSelection = selectedIdx !== -1 || selectedEdgeIdx !== -1;
        const active = hasSelection ? 'nudgeRow'
            : detectionFailed ? 'detectFailedNotice'
                : editorIssues.length ? 'qualityCheckNotice' : 'editorHint';
        for (const [id, element] of Object.entries(editorRows)) element.classList.toggle('is-hidden', id !== active);
        warningButton.textContent = `⚠️ ${editorIssues.join(' ')}`;
        if (active !== 'qualityCheckNotice') setWarningOpen(false);
    }
    function setDetectionFailed(failed) {
        detectionFailed = failed;
        updateEditorRow();
    }
    // 提醒太長時只顯示兩行，點一下看全部
    function setWarningOpen(open) {
        warningButton.classList.toggle('is-open', open);
        warningButton.setAttribute('aria-expanded', String(open));
    }
    warningButton.addEventListener('click', () => setWarningOpen(!warningButton.classList.contains('is-open')));

    let points = []; // [{x, y}, {x, y}, {x, y}, {x, y}]
    let selectedIdx = -1; // 選取的角點（供方向鍵微調使用），-1 = 沒有
    let selectedEdgeIdx = -1; // 選取的邊；邊 i 連接角點 i 和 i + 1
    function selectHandle({ corner = -1, edge = -1 } = {}) {
        selectedIdx = corner;
        selectedEdgeIdx = edge;
        updateEditorRow();
    }
    const getSelectedPoints = () => (selectedIdx !== -1 ? [selectedIdx]
        : selectedEdgeIdx !== -1 ? [selectedEdgeIdx, (selectedEdgeIdx + 1) % 4] : []);

    // ==========================================
    // 2.5 歷史紀錄 (Undo / Redo) 邏輯
    // ==========================================
    let pointsHistory = [];
    let historyIndex = -1;

    function savePointsState() {
        // 如果在返回上一步後又做了新操作，則清除未來的歷史紀錄
        if (historyIndex < pointsHistory.length - 1) {
            pointsHistory = pointsHistory.slice(0, historyIndex + 1);
        }
        // 將當前的 4 個點深度複製 (Deep Copy) 並推入堆疊
        pointsHistory.push(JSON.parse(JSON.stringify(points)));

        // 限制最多儲存 30 步，避免吃掉太多手機記憶體
        if (pointsHistory.length > 30) {
            pointsHistory.shift();
        } else {
            historyIndex++;
        }
        hideSnapToast(); // 角點又變動了，先前的「還原」已不適用
        updateUndoRedoUI();
        updateQualityCheckNotice();
    }

    function updateUndoRedoUI() {
        btnUndo.disabled = historyIndex <= 0;
        btnRedo.disabled = historyIndex >= pointsHistory.length - 1;
    }

    btnUndo.addEventListener('click', () => {
        if (historyIndex > 0) {
            historyIndex--;
            points = JSON.parse(JSON.stringify(pointsHistory[historyIndex]));
            hideSnapToast();
            drawCanvas(); updateUndoRedoUI(); updateQualityCheckNotice();
        }
    });
    btnRedo.addEventListener('click', () => {
        if (historyIndex < pointsHistory.length - 1) {
            historyIndex++;
            points = JSON.parse(JSON.stringify(pointsHistory[historyIndex]));
            hideSnapToast();
            drawCanvas(); updateUndoRedoUI(); updateQualityCheckNotice();
        }
    });

    // ---------- 濾鏡 ----------
    const filterControls = createFilterControls({ onChange: () => refilter() });
    let appliedFilters = filterControls.getState(); // 目前的結果用的設定
    let isRefiltering = false, needsRefilter = false;
    // 用同樣的範圍重新處理。連續調整時，處理完手上這一次才做最後一次，不會越積越多
    async function refilter() {
        if (currentView() !== 'result') return;
        needsRefilter = true;
        setResultBusy(true);
        if (isRefiltering) return;
        isRefiltering = true;
        while (needsRefilter) {
            needsRefilter = false;
            setResultBusy(true);
            if (await processPhoto({ refilter: true }) === 'failed') {
                needsRefilter = false;
                filterControls.setState(appliedFilters);
            }
        }
        isRefiltering = false;
    }

    // ==========================================
    // 3. 畫布變換與 AI 引擎狀態
    // ==========================================
    let transform = { scale: 1, x: 0, y: 0 };
    let activePointers = new Map();
    let initialPinchDistance = null;
    let initialTransform = null;
    let initialPinchCenter = null;
    let initialCanvasOrigin = { x: 0, y: 0 };

    // 換算成照片像素的畫面 1px：控制點和線條用它計算，照片多大、放大幾倍都一樣好按
    const getScreenUnit = () => canvas.width / ((canvas.offsetWidth || canvas.width) * transform.scale);

    const canvasContainer = canvas.parentElement;
    const btnResetZoom = document.getElementById('btnResetZoom');
    const PAN_MARGIN = 24; // 放大後，照片邊緣可以往內拉這麼多，貼邊的角點才好按
    // 照片不會移到看不見的地方：比畫面小的方向置中，比畫面大的方向最多移到邊緣
    function clampTransform({ scale, x, y }) {
        const place = (offset, start, size, room) => {
            const scaled = size * scale;
            return scaled <= room ? (room - scaled) / 2 - start
                : clampNumber(start + offset, room - scaled - PAN_MARGIN, PAN_MARGIN) - start;
        };
        if (scale <= 1) return { scale: 1, x: 0, y: 0 };
        return {
            scale,
            x: place(x, canvas.offsetLeft, canvas.offsetWidth, canvasContainer.clientWidth),
            y: place(y, canvas.offsetTop, canvas.offsetHeight, canvasContainer.clientHeight)
        };
    }

    function updateCanvasTransform() {
        transform = clampTransform(transform);
        btnResetZoom.classList.toggle('is-hidden', transform.scale === 1);
        canvas.style.transform = `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`;
    }

    function resetTransform() {
        transform = { scale: 1, x: 0, y: 0 };
        updateCanvasTransform();
    }
    btnResetZoom.addEventListener('click', () => {
        resetTransform();
        drawCanvas();
    });
    // 面板打開或手機轉向時，照片的顯示大小會改變
    new ResizeObserver(() => {
        if (currentView() !== 'editor') return;
        updateCanvasTransform();
        drawCanvas();
    }).observe(canvasContainer);

    // OpenCV 引擎初始化
    let cvReady = false;
    let engineStatusHideTimer = null;
    let pendingOpenCvAutoDetect = false;
    let allowDeferredAutoDetect = false;

    function setEngineStatus(message, state = 'loading') {
        if (!engineStatus || !engineStatusText) return;
        clearTimeout(engineStatusHideTimer);
        engineStatus.classList.add('is-visible');
        engineStatus.classList.toggle('ready', state === 'ready');
        engineStatus.classList.toggle('warning', state === 'warning');
        engineStatusText.textContent = message;

        if (state === 'ready') {
            engineStatusHideTimer = setTimeout(() => {
                engineStatus.classList.remove('is-visible');
            }, 2500);
        }
    }

    function updateEngineStatus() {
        if (!cvReady) {
            setEngineStatus('影像引擎正在背景載入；你可以先拍照或選取照片。');
            return;
        }
        setEngineStatus('影像引擎已就緒。', 'ready');
    }

    const processBtnLabel = processBtn.querySelector('span');
    function updateProcessButtonState() {
        processBtn.disabled = !cvReady;
        if (processBtnLabel) {
            processBtnLabel.textContent = cvReady ? '裁切圖片' : '影像引擎載入中';
        }
    }

    function getDetectedMessage() {
        return getCutOffSides(points, imageObj.width, imageObj.height).length
            ? '文件好像沒有拍完整，建議重拍。' : '已自動抓邊，可以直接裁切，或拖曳角點調整。';
    }

    async function runPendingOpenCvAutoDetect() {
        if (!pendingOpenCvAutoDetect || !allowDeferredAutoDetect || !cvReady) return;
        if (currentView() !== 'editor') return;

        pendingOpenCvAutoDetect = false;
        allowDeferredAutoDetect = false;
        setImageAnalysisStatus('正在尋找邊界', '影像引擎已載入，正在自動抓取文件邊界。');
        await waitForPaint();

        const ok = await runDetectionByAlgo();
        if (ok) {
            pointsDirty = false;
            savePointsState();
            finishImageAnalysisStatus(getDetectedMessage());
        } else {
            updateQualityCheckNotice();
            setDetectionFailed(true);
            finishImageAnalysisStatus('圖片已載入，可以手動調整角點。');
        }
    }

    function onOpenCvReady() {
        cvReady = true;
        updateEngineStatus();
        updateProcessButtonState();
        drawCanvas(); // 引擎載入前就勾選的「去除陰影 / 白平衡」現在才能預覽
        runPendingOpenCvAutoDetect();
    }

    function onOpenCvSlow() {
        setEngineStatus('網路較慢，影像引擎仍在下載，完成後就能裁切。');
    }

    function onOpenCvError() {
        cvReady = false;
        setEngineStatus('影像引擎載入失敗，請重新整理頁面或確認網路連線。', 'warning');
    }

    // ------------------------------------------------------------------
    // OpenCV Web Worker：主緒 → worker 送 ImageBitmap，回收結果 Blob。
    // 有 Worker + createImageBitmap + OffscreenCanvas 才啟用；否則自動 fallback 到主緒。
    // ------------------------------------------------------------------
    let opencvWorker = null;
    let workerReadyPromise = null;
    let workerAvailable = false;
    let workerMsgId = 0;
    const WORKER_READY_WAIT_MS = 8000;
    const workerPending = new Map();

    function supportsWorkerPipeline() {
        return typeof Worker !== 'undefined'
            && typeof OffscreenCanvas !== 'undefined'
            && typeof createImageBitmap === 'function';
    }

    function postWorker(type, payload, transfer = []) {
        return new Promise((resolve, reject) => {
            if (!opencvWorker) { reject(new Error('worker 未初始化')); return; }
            const id = ++workerMsgId;
            workerPending.set(id, { resolve, reject });
            try {
                opencvWorker.postMessage({ id, type, payload }, transfer);
            } catch (err) {
                workerPending.delete(id);
                reject(err);
            }
        });
    }

    function initOpencvWorker() {
        if (workerReadyPromise) return workerReadyPromise;
        if (!supportsWorkerPipeline()) {
            workerReadyPromise = Promise.resolve(false);
            return workerReadyPromise;
        }
        workerReadyPromise = new Promise((resolve) => {
            try {
                opencvWorker = new Worker(new URL('./workers/opencv-worker.js', import.meta.url));
            } catch (err) {
                console.warn('無法建立 opencv worker', err);
                resolve(false);
                return;
            }
            opencvWorker.onmessage = (e) => {
                const data = e.data || {};
                const { id, ok, error } = data;
                const pending = workerPending.get(id);
                if (!pending) return;
                workerPending.delete(id);
                if (ok) pending.resolve(data);
                else pending.reject(new Error(error || 'worker error'));
            };
            // worker 掛掉（例如 opencv.js 載入失敗）時不會再回訊息，
            // 要主動讓等待中的請求失敗，processBtn 才會改走主緒
            opencvWorker.onerror = (err) => {
                console.error('[opencv-worker onerror]', err);
                workerAvailable = false;
                opencvWorker.terminate();
                opencvWorker = null;
                const waiting = Array.from(workerPending.values());
                workerPending.clear();
                waiting.forEach(({ reject }) => reject(new Error(err.message || 'worker error')));
            };
            // ping 一次，等 worker 內的 opencv.js WASM 初始化完成
            postWorker('ping', null)
                .then(() => { workerAvailable = true; console.log('✅ OpenCV worker 就緒'); resolve(true); })
                .catch((err) => {
                    console.warn('OpenCV worker 初始化失敗，改用主緒 pipeline', err);
                    workerAvailable = false;
                    resolve(false);
                });
        });
        return workerReadyPromise;
    }

    // 背景預熱 worker (不 await 讓 UI 繼續)
    initOpencvWorker();

    updateEngineStatus();

    // 追蹤角點是否已被手動調整過，供 rotate / 切演算法時警告使用
    let pointsDirty = false;

    // 追蹤本張結果是否已被下載 / 加入多頁 / 分享，供「下一張」提示避免資料遺失
    let resultSaved = false;
    function setResultSaved(saved) {
        resultSaved = saved;
        // 已經保存了，下一步是掃下一張
        for (const [button, isNext] of [[saveBtn, !saved], [document.getElementById('btnNextScan'), saved]]) {
            button.classList.toggle('button-primary', isNext);
            button.classList.toggle('button-muted', !isNext);
        }
    }

    // autoSnap toast：當自動吸附把角落拉很遠時提示，並提供還原 / 關掉快捷
    const snapToastEl = document.getElementById('snapToast');
    const snapToastUndo = document.getElementById('snapToastUndo');
    const snapToastDisable = document.getElementById('snapToastDisable');
    let snapToastTimer = null;
    let pointsBeforeSnap = null; // 放開手指當下、尚未吸附的角點，供「還原」使用
    function hideSnapToast() {
        snapToastEl?.classList.add('is-hidden');
        pointsBeforeSnap = null;
        if (snapToastTimer) { clearTimeout(snapToastTimer); snapToastTimer = null; }
    }
    function showSnapToast(beforeSnap) {
        if (!snapToastEl) return;
        pointsBeforeSnap = beforeSnap;
        snapToastEl.classList.remove('is-hidden');
        if (snapToastTimer) clearTimeout(snapToastTimer);
        snapToastTimer = setTimeout(hideSnapToast, 3500);
    }
    // 只取消吸附、保留使用者的拖曳；要連拖曳一起取消可再按「上一步」
    snapToastUndo?.addEventListener('click', () => {
        if (pointsBeforeSnap) {
            points = pointsBeforeSnap;
            pointsHistory[historyIndex] = JSON.parse(JSON.stringify(points));
            drawCanvas();
            updateQualityCheckNotice();
        }
        hideSnapToast();
    });
    snapToastDisable?.addEventListener('click', () => {
        const chk = document.getElementById('autoSnap');
        if (chk) chk.checked = false;
        updateSnapUI();
        hideSnapToast();
    });

    // 處理濾鏡面板的展開與收起
    openFiltersBtn.addEventListener('click', () => setOpenSheet('filters'));
    closeFiltersBtn.addEventListener('click', () => setOpenSheet(null));
    for (const id of ['openAdvancedBtn', 'btnTryOtherDetect']) {
        document.getElementById(id).addEventListener('click', () => setOpenSheet('advanced'));
    }
    document.getElementById('closeAdvancedBtn').addEventListener('click', () => setOpenSheet(null));

    // 將圖片載入完成的邏輯獨立出來，以便旋轉後能重複使用
    // 還在分析時就換了下一張或回首頁：舊的流程要停下來，不能改到新照片的狀態
    let imageLoadId = 0;
    imageObj.onload = async () => {
        const loadId = ++imageLoadId;
        const isStale = () => loadId !== imageLoadId;
        revokeCurrentImageObjectUrl();
        resultTurns = 0;

        setImagePrepStatus('正在開啟編輯器', '正在建立裁切框與檢查圖片品質。');
        await waitForPaint();
        if (isStale()) return;

        canvas.width = imageObj.width;
        canvas.height = imageObj.height;
        hideMagnifier();
        pointsDirty = false;
        if (editingPage && !editingPage.isLoaded) return showEditingPage(isStale);
        showView('editor');
        hideImagePrepStatus();

        resetTransform(); // 載入新圖片時重置縮放狀態

        // 給預設的 4 個點 (內縮 10%)
        const w = imageObj.width, h = imageObj.height;
        const m = Math.min(w, h) * 0.1;
        points = [ {x: m, y: m}, {x: w-m, y: m}, {x: w-m, y: h-m}, {x: m, y: h-m} ];
        detectionFailed = false;
        selectHandle();
        allowDeferredAutoDetect = true;
        pendingOpenCvAutoDetect = false;
        drawCanvas();
        updateSourceQualityNotice();
        state.imageQualityIssues = analyzeImageQuality();

        setImageAnalysisStatus('正在分析圖片', '正在自動抓取文件邊界，完成後會顯示可調整的角點。');
        await waitForPaint();
        if (isStale()) return;

        // 依使用者選擇的演算法執行自動偵測；影像引擎尚未就緒時延後執行
        let autoDetected = false;
        if (cvReady) {
            setImageAnalysisStatus('正在尋找邊界', '正在使用所選演算法抓取文件邊界。');
            await waitForPaint();
            if (isStale()) return;
            autoDetected = await runDetectionByAlgo();
            if (isStale()) return;
            allowDeferredAutoDetect = false;
        } else {
            pendingOpenCvAutoDetect = true;
            setImageAnalysisStatus('等待影像引擎', '圖片已準備好，影像引擎載入後會自動嘗試抓取邊界。');
            setEngineStatus('照片已載入；影像引擎仍在背景載入，完成後會自動嘗試抓取邊界。');
        }
        updateProcessButtonState();

        // 重置歷史紀錄，並儲存第一筆初始點位狀態
        pointsHistory = [];
        historyIndex = -1;
        savePointsState();

        if (!pendingOpenCvAutoDetect) {
            setDetectionFailed(!autoDetected);
            finishImageAnalysisStatus(autoDetected ? getDetectedMessage() : '圖片已載入，可以手動調整角點。');
        }
    };

    imageObj.onerror = async () => {
        hideImagePrepStatus();
        hideImageAnalysisStatus();
        if (editingPage && !editingPage.isLoaded) return failPageEdit('圖片載入失敗');
        await showNotice('圖片載入失敗，請重新選取照片。');
        if (cardMode.isActive()) goHome();
        else if (editingPage) leavePageEdit();
        else if (queue.total > 1 || queue.fromPreview) finishPhoto();
    };

    // 處理照片選擇的共用邏輯 (加入記憶體防護預縮放)
    const handleFileSelect = async (e) => {
        const files = [...e.target.files], fromCamera = e.target === cameraInput;
        e.target.value = ''; // 重複選取同一張照片也能觸發更新
        const onPick = usePhotos;
        usePhotos = null;
        if (files.length) await (onPick ? onPick(files, { fromCamera }) : openPhotos(files, { fromCamera }));
    };

    // 回傳是否成功（途中離開也算，因為不需要再處理）
    let prepareId = 0;
    async function openPhoto(file) {
        cancelProcessing();
        const id = ++prepareId;
        const isCard = cardMode.isActive();
        const position = isCard ? getSideName() : queue.total > 1 ? getQueuePosition() : '';

        setImagePrepStatus(position ? `正在讀取${position}` : '正在讀取圖片', '已收到照片，正在解碼並準備預覽。');
        await waitForPaint();

        try {
            const result = await prepareImageFile(file, {
                getSourceImageMaxDimension,
                setStatus: setImagePrepStatus,
                waitForPaint,
                formatDimensions
            });
            if (id !== prepareId) return true;
            state.sourceImageInfo = result.sourceImageInfo;
            state.currentFile = result.file;
            // 同一份文件的每一頁、證件的正反面用同樣的濾鏡；換一份文件就重置，除非使用者指定沿用
            const isNextPage = isCard ? cardMode.getSides().length > 0
                : !!editingPage || isAddingToDocument() || queue.total - queue.waiting.length > 1;
            const keepFilters = isNextPage || document.getElementById('chkKeepFilters').checked;
            if (!keepFilters) filterControls.reset();
            setImageSourceFromFile(state.currentFile);
            return true;
        } catch (err) {
            if (id !== prepareId) return true;
            console.error('圖片準備失敗', err);
            hideImagePrepStatus();
            await showNotice(position && !isCard ? `${position}無法讀取，已略過。` : `${position || '圖片'}無法讀取，請重新選取照片。`);
            return false;
        }
    }

    cameraInput.addEventListener('change', handleFileSelect);
    galleryInput.addEventListener('change', handleFileSelect);

    // 手機版專用：透過按鈕主動讀取剪貼簿 API；不支援 clipboard.read 就整顆按鈕隱藏，避免使用者點了報錯
    const btnPaste = document.getElementById('btnPaste');
    if (btnPaste && navigator.clipboard?.read) {
        btnPaste.classList.remove('is-hidden');
    }
    if (btnPaste) {
        btnPaste.addEventListener('click', async () => {
            if (!await chooseDocumentForNextPage()) return;
            try {
                const clipboardItems = await navigator.clipboard.read();
                let foundImage = false;
                for (const clipboardItem of clipboardItems) {
                    for (const type of clipboardItem.types) {
                        if (type.startsWith('image/')) {
                            const blob = await clipboardItem.getType(type);
                            const file = new File([blob], "pasted_image.jpg", { type: type });
                            openPhotos([file]);
                            foundImage = true;
                            break;
                        }
                    }
                    if (foundImage) break;
                }
                if (!foundImage) {
                    showNotice('剪貼簿中沒有找到圖片喔！請先複製一張圖片再試一次。');
                }
            } catch (err) {
                console.error('讀取剪貼簿失敗:', err);
                showNotice('無法讀取剪貼簿。請確保網頁處於 HTTPS 安全連線，並允許剪貼簿讀取權限。');
            }
        });
    }

    // 貼上會直接換掉目前的畫面，有還沒保存的內容時先確認
    async function confirmReplaceByPaste() {
        const ask = message => askConfirm({ message, confirm: '放棄並貼上', cancel: '不要貼上' });
        if (queue.waiting.length) return ask(`還有 ${queue.waiting.length} 張選好的照片沒處理，貼上新圖片就要重新選取。`);
        if (hasUnsavedResult()) return ask('這張還沒儲存、分享或加入多頁，貼上新圖片就沒了。');
        if (pointsDirty && currentView() === 'editor') return ask('貼上新圖片會換掉目前正在調整的照片。');
        return true;
    }

    // 支援從剪貼簿貼上照片
    window.addEventListener('paste', async (e) => {
        if (markupEditor.isOpen() || isChoiceOpen()) return; // 正在輸入浮水印文字，或在回答問題
        const items = (e.clipboardData || window.clipboardData).items;
        for (let i = 0; i < items.length; i++) {
            if (items[i].kind === 'file' && items[i].type.startsWith('image/')) {
                const file = items[i].getAsFile();
                if (!await confirmReplaceByPaste() || !await chooseDocumentForNextPage()) break;
                resultMarkup = createEmptyMarkup(); // 換成另一份文件，不需要提醒遮蓋已清除
                resetFileNameForNextDocument();
                openPhotos([file]);
                break; // 找到第一張圖片就停止並處理
            }
        }
    });

    // 處理圖片旋轉 90 度
    btnRotate.addEventListener('click', async () => {
        if (!state.currentFile) return;
        // 旋轉後會重新自動偵測角點，若使用者已經手動微調過則先確認
        if (pointsDirty) {
            const proceed = await askConfirm({ message: '旋轉後會重新抓邊，蓋掉你剛才調整的位置。', confirm: '旋轉', cancel: '保留我的調整' });
            if (!proceed) return;
        }
        cancelProcessing();

        // 建立離線畫布來進行影像旋轉
        const offCanvas = document.createElement('canvas');
        const offCtx = offCanvas.getContext('2d');
        offCanvas.width = imageObj.height;
        offCanvas.height = imageObj.width;

        // 旋轉 90 度並重繪
        offCtx.translate(offCanvas.width / 2, offCanvas.height / 2);
        offCtx.rotate(90 * Math.PI / 180);
        offCtx.drawImage(imageObj, -imageObj.width / 2, -imageObj.height / 2);

        // 將旋轉後的圖片轉回 File 物件，以便正確傳送給後端 API
        const dataUrl = offCanvas.toDataURL('image/jpeg', 0.95);
        const arr = dataUrl.split(',');
        const mime = arr[0].match(/:(.*?);/)[1];
        const bstr = atob(arr[1]);
        let n = bstr.length;
        const u8arr = new Uint8Array(n);
        while(n--) { u8arr[n] = bstr.charCodeAt(n); }

        state.currentFile = new File([u8arr], "rotated.jpg", {type: mime});
        if (state.sourceImageInfo) {
            state.sourceImageInfo = {
                ...state.sourceImageInfo,
                originalWidth: state.sourceImageInfo.originalHeight,
                originalHeight: state.sourceImageInfo.originalWidth,
                workingWidth: offCanvas.width,
                workingHeight: offCanvas.height
            };
        }
        setImageSourceFromDataUrl(dataUrl); // 觸發 onload，自動重設畫布並執行自動偵測
    });

    function clampNumber(value, min, max) {
        return Math.max(min, Math.min(max, value));
    }

    function isUsableQuad(quad) {
        if (!quad || quad.length !== 4) return false;
        if (quad.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return false;

        const uniqueCount = new Set(quad.map(p => `${Math.round(p.x)},${Math.round(p.y)}`)).size;
        if (uniqueCount < 4) return false;

        const areaRatio = getPolygonArea(quad) / Math.max(1, imageObj.width * imageObj.height);
        return areaRatio >= 0.03 && areaRatio <= 0.98;
    }

    // ==========================================
    // 3.5 進階自動偵測演算法：Canny + Hough / RANSAC
    // ==========================================

    // ---------- 通用偵測工具 ----------

    // 依裝置能力挑選偵測用的縮圖大小 (更大 = 邊緣資訊更完整，但更慢)
    function getDetectionTargetSize() {
        const mem = Number(navigator.deviceMemory) || 4;
        if (mem < 4) return 600;
        if (mem >= 8) return 900;
        return 800;
    }

    // 建立三演算法共用的前置處理管線
    // quad 已經是原圖座標
    function applyDetectionResult(quad) {
        if (!isUsableQuad(quad)) return false;
        points = quad;
        selectHandle();
        drawCanvas();
        return true;
    }

    const DETECTION_METHODS = {
        auto: ['contour', 'line', 'ransac'],
        'canny-hough': ['line'],
        'canny-contour': ['contour'],
        ransac: ['ransac']
    };

    // 依選單挑選的演算法偵測邊界並套用；找不到時回傳 false、不改動角點
    async function runDetectionByAlgo(algo = getCurrentDetectionAlgo()) {
        if (!cvReady) return false;
        const source = imageObj.src;
        const pointsBefore = JSON.stringify(points);
        try {
            const result = await detectDocument(cv, imageObj, {
                targetHeight: getDetectionTargetSize(),
                methods: DETECTION_METHODS[algo] || DETECTION_METHODS.auto,
                pause: async () => {
                    await new Promise(resolve => setTimeout(resolve, 0)); // 讓步，避免佔滿主緒
                    // 偵測途中換了照片，或使用者已經自己動手調整，就不要再蓋掉
                    return imageObj.src === source && JSON.stringify(points) === pointsBefore;
                }
            });
            if (!result) return false;
            console.log(`✅ 偵測選用 ${result.method}（分數 ${result.score.toFixed(2)}）`);
            return applyDetectionResult(result.quad);
        } catch (err) {
            console.warn('邊界偵測失敗', err);
            return false;
        }
    }

    // 放大鏡只在調整角點時出現，停手一段時間後收起，才不會一直擋住照片。
    // 獨立於照片的畫布：照片放大時不會跟著變大、被切掉，也比較清楚
    const MAGNIFIER_HIDE_MS = 4000;
    const MAGNIFIER_SIZE = 112;  // 畫面像素，與 CSS 相同
    const MAGNIFIER_ZOOM = 2.5;  // 比目前看到的照片再放大幾倍
    const magnifier = document.getElementById('magnifier');
    let magnifierVisible = false;
    let magnifierTimer = null;
    function showMagnifier() {
        magnifierVisible = true;
        clearTimeout(magnifierTimer);
        magnifierTimer = setTimeout(() => {
            if (gesture?.points) return showMagnifier(); // 手指還按著
            hideMagnifier();
        }, MAGNIFIER_HIDE_MS);
    }
    function hideMagnifier() {
        magnifierVisible = false;
        magnifier.classList.add('is-hidden');
        clearTimeout(magnifierTimer);
    }

    function drawMagnifier() {
        const targets = getSelectedPoints().map(i => points[i]);
        magnifier.classList.toggle('is-hidden', !magnifierVisible || !targets.length);
        if (!magnifierVisible || !targets.length) return;

        const center = {
            x: targets.reduce((sum, p) => sum + p.x, 0) / targets.length,
            y: targets.reduce((sum, p) => sum + p.y, 0) / targets.length
        };
        // 放在手指的另一側
        const box = canvasContainer.getBoundingClientRect(), photo = canvas.getBoundingClientRect();
        const screenX = photo.left + center.x / canvas.width * photo.width;
        magnifier.classList.toggle('is-right', screenX < box.left + box.width / 2);

        const pixels = Math.round(MAGNIFIER_SIZE * (window.devicePixelRatio || 1));
        if (magnifier.width !== pixels) magnifier.width = magnifier.height = pixels;
        const mag = magnifier.getContext('2d');
        const size = MAGNIFIER_SIZE * getScreenUnit() / MAGNIFIER_ZOOM; // 看得到的範圍（照片像素）
        const scale = pixels / size;
        mag.setTransform(1, 0, 0, 1, 0, 0);
        mag.fillStyle = '#000000';
        mag.fillRect(0, 0, pixels, pixels);
        mag.setTransform(scale, 0, 0, scale, pixels / 2 - center.x * scale, pixels / 2 - center.y * scale);
        mag.drawImage(imageObj, 0, 0);
        // 裁切框也畫進來，看得出有沒有貼齊紙邊
        mag.strokeStyle = '#00FF00';
        mag.lineWidth = 1.5 * pixels / MAGNIFIER_SIZE / scale;
        mag.beginPath();
        points.forEach(p => mag.lineTo(p.x, p.y));
        mag.closePath();
        mag.stroke();
        // 中心點
        mag.setTransform(1, 0, 0, 1, 0, 0);
        mag.fillStyle = '#FFEB3C';
        mag.beginPath();
        mag.arc(pixels / 2, pixels / 2, pixels / MAGNIFIER_SIZE * 2.5, 0, Math.PI * 2);
        mag.fill();
    }

    // 繪製 Canvas
    function drawCanvas() {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(imageObj, 0, 0);
        if (points.length !== 4) return;
        drawMagnifier();

        const unit = getScreenUnit();
        const tracePolygon = () => {
            points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
            ctx.closePath();
        };
        // 框外調暗，一眼看出會留下哪裡；拖曳時不調暗，才看得清楚紙邊
        if (!gesture?.moved) {
            ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
            ctx.beginPath();
            ctx.rect(0, 0, canvas.width, canvas.height);
            tracePolygon();
            ctx.fill('evenodd');
        }
        ctx.strokeStyle = '#00FF00';
        ctx.lineWidth = 2 * unit;
        ctx.beginPath();
        tracePolygon();
        ctx.stroke();

        const drawHandle = ({ x, y }, color, radius, isSelected) => {
            ctx.beginPath();
            ctx.arc(x, y, (isSelected ? radius + 3 : radius) * unit, 0, 2 * Math.PI);
            ctx.fillStyle = isSelected ? '#FFEB3C' : color;
            ctx.fill();
            ctx.lineWidth = 2 * unit;
            ctx.strokeStyle = isSelected ? '#D32F2F' : '#FFFFFF';
            ctx.stroke();
        };
        getEdgeMidpoints().forEach((p, i) => drawHandle(p, '#1976D2', 6, i === selectedEdgeIdx));
        points.forEach((p, i) => drawHandle(p, '#D32F2F', 8, i === selectedIdx));
    }

    const getEdgeMidpoints = () => points.map((p, i) => ({ x: (p.x + points[(i + 1) % 4].x) / 2, y: (p.y + points[(i + 1) % 4].y) / 2 }));

    // 一起平移指定的角點，但不讓任何一點超出圖片；回傳實際移動量
    function movePointsBy(indices, dx, dy) {
        const xs = indices.map(i => points[i].x);
        const ys = indices.map(i => points[i].y);
        const moved = {
            dx: clampNumber(dx, -Math.min(...xs), imageObj.width - Math.max(...xs)),
            dy: clampNumber(dy, -Math.min(...ys), imageObj.height - Math.max(...ys))
        };
        indices.forEach(i => {
            points[i].x += moved.dx;
            points[i].y += moved.dy;
        });
        return moved;
    }

    // 處理手機觸控拖拉邏輯
    function getPointerPos(e) {
        const rect = canvas.getBoundingClientRect();
        const clientX = e.touches ? e.touches[0].clientX : e.clientX;
        const clientY = e.touches ? e.touches[0].clientY : e.clientY;
        // 將螢幕點擊座標換算回圖片的真實解析度座標
        return {
            x: (clientX - rect.left) * (canvas.width / rect.width),
            y: (clientY - rect.top) * (canvas.height / rect.height)
        };
    }

    // 呼叫 OpenCV.js 執行本機端局部邊緣吸附
    // 新版：於角點鄰域跑 Canny + HoughLinesP 找兩條主線的交點，再用 cornerSubPix 做次像素精修
    // 回傳 true 代表角點被拉動得比較遠，需要提示使用者
    function snapPoint(idx) {
        if (!cvReady || !document.getElementById('autoSnap').checked) return false;
        const pt = points[idx];

        // 根據拉桿決定吸附力道
        const strengthValue = parseInt(document.getElementById('snapStrength').value, 10);
        const strengthMap = {
            1: 0.03,
            2: 0.05,
            3: 0.07,
            4: 0.09,
            5: 0.12
        };
        const percent = strengthMap[strengthValue] || 0.05;
        const cropR = Math.max(20, Math.floor(Math.max(imageObj.width, imageObj.height) * percent));

        try {
            const snapped = snapCorner(cv, imageObj, points, idx, {
                targetHeight: getDetectionTargetSize(),
                maxMove: cropR
            });
            if (!snapped) return false;
            const jumpDist = Math.hypot(snapped.x - pt.x, snapped.y - pt.y);
            points[idx].x = clampNumber(snapped.x, 0, imageObj.width);
            points[idx].y = clampNumber(snapped.y, 0, imageObj.height);
            drawCanvas();
            return jumpDist > cropR * 0.25;
        } catch (e) {
            console.warn("自動吸附失敗", e);
            return false;
        }
    }

    // ==========================================
    // 4. 觸控與滑鼠手勢處理 (多點觸控支援)
    // ==========================================

    // 處理按下事件 (Touch Start / Mouse Down)
    // 追蹤 canvas 是否有活動觸控，用來鎖定濾鏡按鈕與其他容易誤觸的 UI
    function updateCanvasActiveState() {
        const active = activePointers.size > 0;
        document.body.classList.toggle('canvas-pointer-active', active);
    }

    const HANDLE_REACH = 26;   // 控制點的觸控範圍（畫面像素），比看到的圓點大很多
    const DRAG_THRESHOLD = 6;  // 手指滑超過這麼多才開始移動，輕點只會選取
    // 一指的手勢：{ from, points: 要移動的角點, moved }；points 為 null 時是平移照片
    let gesture = null;

    // 離手指最近的控制點；一樣近時角點優先
    function findHandle(pos) {
        const reach = HANDLE_REACH * getScreenUnit();
        return [...points.map((p, corner) => ({ p, corner })), ...getEdgeMidpoints().map((p, edge) => ({ p, edge }))]
            .map(({ p, ...handle }) => ({ handle, distance: Math.hypot(p.x - pos.x, p.y - pos.y) }))
            .filter(({ distance }) => distance <= reach)
            .sort((a, b) => a.distance - b.distance)[0]?.handle;
    }

    // 移動完成：吸附紙邊並存成一步。沒有移動時不做事
    function finishDrag() {
        const { points: targets, moved } = gesture || {};
        gesture = null;
        if (!targets || !moved) return;
        allowDeferredAutoDetect = false;
        pendingOpenCvAutoDetect = false;
        const beforeSnap = JSON.parse(JSON.stringify(points));
        const pulledFar = targets.map(snapPoint).some(Boolean);
        pointsDirty = true;
        detectionFailed = false; // 使用者已經自己調整了
        savePointsState(); // 每次拖曳完成後，儲存狀態供復原
        if (pulledFar) showSnapToast(beforeSnap);
    }

    canvas.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        canvas.setPointerCapture?.(e.pointerId);
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        updateCanvasActiveState();

        if (activePointers.size === 2) {
            // --- 雙指模式：開始縮放 (Pinch to Zoom) ---
            finishDrag();
            hideMagnifier();
            selectHandle();
            const pts = Array.from(activePointers.values());
            initialPinchDistance = Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
            initialPinchCenter = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
            initialTransform = { ...transform };
            // 畫布未位移時的左上角：transform 是相對於它計算，手勢座標則是相對於視窗
            const rect = canvas.getBoundingClientRect();
            initialCanvasOrigin = { x: rect.left - transform.x, y: rect.top - transform.y };
            drawCanvas(); // 取消選取狀態
        } else if (activePointers.size === 1 && points.length === 4) {
            // --- 單指模式：選取並拖曳控制點；其他地方用來平移放大後的照片 ---
            const handle = findHandle(getPointerPos(e));
            selectHandle(handle);
            gesture = { from: { x: e.clientX, y: e.clientY }, points: handle ? getSelectedPoints() : null, moved: false };
            if (handle) showMagnifier();
            else hideMagnifier();
            drawCanvas();
        }
    });

    // 處理移動事件 (Touch Move / Mouse Move)
    canvas.addEventListener('pointermove', (e) => {
        e.preventDefault();
        if (!activePointers.has(e.pointerId)) return;
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

        if (activePointers.size === 2 && initialPinchDistance) {
            // --- 雙指模式：執行縮放與平移計算 ---
            const pts = Array.from(activePointers.values());
            const currentDistance = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
            const currentCenter = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
            const newScale = clampNumber(initialTransform.scale * currentDistance / initialPinchDistance, 1, 10);
            const scaleRatio = newScale / initialTransform.scale;
            const { x: ox, y: oy } = initialCanvasOrigin;
            transform = {
                scale: newScale,
                x: currentCenter.x - ox - (initialPinchCenter.x - ox - initialTransform.x) * scaleRatio,
                y: currentCenter.y - oy - (initialPinchCenter.y - oy - initialTransform.y) * scaleRatio
            };
            updateCanvasTransform();
            return;
        }

        if (activePointers.size !== 1 || !gesture) return;
        if (!gesture.moved) {
            if (Math.hypot(e.clientX - gesture.from.x, e.clientY - gesture.from.y) < DRAG_THRESHOLD) return;
            gesture.moved = true;
            gesture.from = { x: e.clientX, y: e.clientY }; // 從這裡開始算，角點才不會突然跳一下
        }
        const dx = e.clientX - gesture.from.x, dy = e.clientY - gesture.from.y;
        if (gesture.points) {
            // 角點跟著手指移動的量走，不會跳到手指底下，所以手指不用對準、也不會擋住它
            const unit = getScreenUnit();
            const moved = movePointsBy(gesture.points, dx * unit, dy * unit);
            // 只前進實際移動的量：碰到圖片邊界後往回拖，控制點才會跟手指對齊
            gesture.from = { x: gesture.from.x + moved.dx / unit, y: gesture.from.y + moved.dy / unit };
            drawCanvas();
        } else {
            transform.x += dx;
            transform.y += dy;
            gesture.from = { x: e.clientX, y: e.clientY };
            updateCanvasTransform();
        }
    });

    // 處理放開/取消事件 (Touch End / Mouse Up)
    const pointerUpHandler = (e) => {
        if (!activePointers.delete(e.pointerId)) return;
        e.preventDefault();
        updateCanvasActiveState();
        initialPinchDistance = null;
        if (activePointers.size === 0) {
            finishDrag();
            drawCanvas(); // 完成所有操作後最終重繪
        } else if (activePointers.size === 1) {
            // 從兩指變回單指時，剩下的手指接著平移，防止畫面跳動
            const [remaining] = activePointers.values();
            gesture = { from: { ...remaining }, points: null, moved: true };
        }
    };
    canvas.addEventListener('pointerup', pointerUpHandler);
    canvas.addEventListener('pointercancel', pointerUpHandler);

    // 方向鍵微調邏輯；回傳角點是否真的有移動（歷史紀錄由呼叫端在放開按鍵時儲存）
    const nudgePoint = (dx, dy) => {
        const step = parseInt(document.getElementById('nudgeStep').value, 10);
        const targets = getSelectedPoints();
        if (!targets.length) return false;

        showMagnifier();
        allowDeferredAutoDetect = false;
        pendingOpenCvAutoDetect = false;
        const moved = movePointsBy(targets, dx * step, dy * step);
        if (!moved.dx && !moved.dy) return false;
        drawCanvas();
        pointsDirty = true;
        detectionFailed = false;
        return true;
    };
    // 支援「按住連發」的方向鍵：pointerdown 立即動一次，400ms 後開始每 60ms 加速一次，並附上輕震動回饋
    function bindNudgeButton(id, dx, dy) {
        const btn = document.getElementById(id);
        if (!btn) return;
        let holdTimer = null;
        let repeatTimer = null;
        const vibrate = () => { try { navigator.vibrate?.(12); } catch (_) {} };
        let moved = false;
        const fire = () => { if (nudgePoint(dx, dy)) { moved = true; vibrate(); } };
        const stop = () => {
            if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
            if (repeatTimer) { clearInterval(repeatTimer); repeatTimer = null; }
            // 一次按壓（含長按連發）只算一步，避免長按把復原紀錄洗掉
            if (moved) { moved = false; savePointsState(); }
        };
        btn.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            fire();
            holdTimer = setTimeout(() => {
                repeatTimer = setInterval(fire, 60);
            }, 400);
        });
        ['pointerup', 'pointerleave', 'pointercancel', 'blur'].forEach(ev => btn.addEventListener(ev, stop));
    }
    bindNudgeButton('btnUp', 0, -1);
    bindNudgeButton('btnDown', 0, 1);
    bindNudgeButton('btnLeft', -1, 0);
    bindNudgeButton('btnRight', 1, 0);

    // 蒐集本次裁切的所有參數；讓 worker 版與主緒 fallback 版共用同一個來源
    function collectProcessParams() {
        return {
            points: points.map(p => ({ x: p.x, y: p.y })),
            aspectRatio: getSelectedAspectRatio(),
            filters: filterControls.getParams()
        };
    }

    // Blob → data URL：確保下游的分享 / 儲存 / 加入多頁
    // 那幾個 handler 讀到 resultImage.src 時仍是 data:image/... 開頭
    function blobToDataURL(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error || new Error('FileReader 失敗'));
            reader.readAsDataURL(blob);
        });
    }

    function setResultSize(bytes) {
        document.getElementById('resultSize').textContent =
            typeof bytes === 'number' ? `· ${formatBytes(bytes)}` : '';
    }

    function setResultDimensions(width, height) {
        document.getElementById('resultResolution').textContent = `${width} x ${height} 像素`;
    }

    // refilter：範圍沒變、只換濾鏡，所以旋轉、遮蓋和浮水印都保留
    async function showResultCard(original, refilter, isCancelled) {
        const previous = cleanResult?.original;
        const sameArea = refilter && previous?.width === original.width && previous.height === original.height;
        const markup = sameArea ? resultMarkup : createEmptyMarkup();
        if (!sameArea) {
            // 重新裁切時沿用原本的浮水印；新的一頁用整份文件的，證件的另一面用上一面的
            const carried = editingPage ? null : cardMode.isActive() ? cardMode.getWatermark() : isAddingToDocument() ? documentWatermark : null;
            const watermark = resultMarkup.watermark.text ? resultMarkup.watermark : carried;
            if (watermark) markup.watermark = { ...watermark };
        }
        const markupCleared = !sameArea && resultMarkup.boxes.length > 0;
        const result = await renderResult(original, resultTurns, markup);
        if (isCancelled()) return;
        showResult(result);
        if (!refilter || markupCleared) updateMarkupInfo(markupCleared);
        if (refilter) return;
        showView('result');
        updateQualityCheckNotice();
        // 先載入 PDF 套件：分享必須緊接在使用者點按之後，等下載會被瀏覽器拒絕
        if (canSharePdf) getJsPdfConstructor().catch(() => {});
    }

    // ==========================================
    // 5. 核心影像處理管線 (OpenCV.js) — 有 Worker 就走 Worker，沒有就主緒 fallback
    // ==========================================
    // 裁切是非同步的：途中換照片或旋轉時，把編號加一讓舊的裁切作廢，結果才不會蓋掉新畫面
    let processJobId = 0;
    function endProcessing() {
        loading.style.display = 'none';
        processBtn.disabled = !cvReady;
        if (processBtnLabel) processBtnLabel.textContent = '裁切圖片';
        setResultBusy(false);
    }
    function cancelProcessing() {
        processJobId++;
        needsRefilter = false;
        endProcessing();
    }

    processBtn.addEventListener('click', () => processPhoto());

    // 回傳 'done' | 'cancelled' | 'failed'
    async function processPhoto({ refilter = false } = {}) {
        if (!cvReady) {
            setEngineStatus('影像引擎仍在背景載入，請稍候幾秒再裁切。');
            updateProcessButtonState();
            setResultBusy(false);
            return 'failed';
        }
        const jobId = ++processJobId;
        const isCancelled = () => jobId !== processJobId;
        loading.style.display = 'block'; processBtn.disabled = true;

        // 稍微延遲以確保瀏覽器有空檔渲染 Loading UI
        await new Promise(resolve => setTimeout(resolve, 50));
        if (isCancelled()) return 'cancelled';

        const params = collectProcessParams();
        const usedFilters = filterControls.getState();

        // -------- 優先走 Web Worker --------
        try {
            // 主緒引擎已就緒；worker 若遲遲沒好就先用主緒處理，不讓使用者乾等
            const workerReady = await Promise.race([
                initOpencvWorker(),
                new Promise(resolve => setTimeout(() => resolve(false), WORKER_READY_WAIT_MS))
            ]);
            if (isCancelled()) return 'cancelled';
            if (workerReady && workerAvailable) {
                const bitmap = await createImageBitmap(imageObj);
                const workerRes = await postWorker('process', {
                    imageBitmap: bitmap,
                    points: params.points,
                    aspectRatio: params.aspectRatio,
                    filters: params.filters
                }, [bitmap]);
                // 轉成 data URL 讓分享 / 儲存 / 加入多頁通用
                const dataUrl = await blobToDataURL(workerRes.blob);
                if (isCancelled()) return 'cancelled';
                await showResultCard({ dataUrl, size: workerRes.blob.size, width: workerRes.width, height: workerRes.height }, refilter, isCancelled);
                if (isCancelled()) return 'cancelled';
                appliedFilters = usedFilters;
                endProcessing();
                return 'done';
            }
        } catch (err) {
            if (isCancelled()) return 'cancelled';
            console.warn('Worker 處理失敗，改用主緒 pipeline', err);
        }

        // -------- Fallback: 主緒 pipeline (保留原本實作) --------
        let src = null;
        let srcTri = null;
        let dstTri = null;
        let perspectiveTransform = null;
        let warped = null;
        let baseEnhanced = null;
        let maxSharpened = null;
        let sharpenKernel = null;
        let tempImg = null;
        let hsv = null;
        let channels = null;
        let saturationChannel = null;
        let finalResult = null;
        let grayMat = null;
        try {
            src = cv.imread(imageObj);

            // --------------------------------------------------
            // 步驟 1：順時針排序 4 個點，並以照片中的「上方」當頂邊
            // --------------------------------------------------
            // 1.1 計算中心點
            let cx = (points[0].x + points[1].x + points[2].x + points[3].x) / 4;
            let cy = (points[0].y + points[1].y + points[2].y + points[3].y) / 4;

            // 1.2 依據角度順時針排序
            let sortedPoints = [...points].sort((a, b) => {
                return Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx);
            });

            // 1.3 以照片中的「上方」當頂邊，直式文件維持直式。
            // 頂邊 = 最朝右的那條邊（順時針走時，頂邊由左往右、底邊由右往左）
            const rightward = sortedPoints.map((p, i) => {
                const next = sortedPoints[(i + 1) % 4];
                return (next.x - p.x) / (Math.hypot(next.x - p.x, next.y - p.y) || 1);
            });
            const topIdx = [0, 1, 2, 3].reduce((best, i) =>
                rightward[i] - rightward[(i + 2) % 4] > rightward[best] - rightward[(best + 2) % 4] ? i : best);
            sortedPoints.push(...sortedPoints.splice(0, topIdx));

            let tl = sortedPoints[0];
            let tr = sortedPoints[1];
            let br = sortedPoints[2];
            let bl = sortedPoints[3];

            srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y]);

            // 計算兩側寬度與高度，取最大值作為校正後的基準解析度
            let wA = Math.hypot(br.x - bl.x, br.y - bl.y);
            let wB = Math.hypot(tr.x - tl.x, tr.y - tl.y);
            let maxWidth = Math.max(wA, wB);

            let hA = Math.hypot(tr.x - br.x, tr.y - br.y);
            let hB = Math.hypot(tl.x - bl.x, tl.y - bl.y);
            let maxHeight = Math.max(hA, hB);

            const selectedRatio = params.aspectRatio;
            let finalW, finalH;
            if (selectedRatio === 0) {
                // 自由比例：以偵測到的四邊形實際比例決定
                finalW = Math.round(maxWidth);
                finalH = Math.round(maxHeight);
            } else {
                // 鎖定使用者選的比例：把裁切結果強制成該長寬比，避免文件被壓扁
                // 取較長邊當基準，讓輸出解析度不會被壓縮到失真
                const baseLong = Math.max(maxWidth, maxHeight);
                if (maxWidth >= maxHeight) {
                    finalW = Math.round(baseLong);
                    finalH = Math.round(baseLong / selectedRatio);
                } else {
                    finalH = Math.round(baseLong);
                    finalW = Math.round(baseLong / selectedRatio);
                }
            }

            // --------------------------------------------------
            // 步驟 2：執行透視變換 (Perspective Transform)
            // --------------------------------------------------
            dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, finalW - 1, 0, finalW - 1, finalH - 1, 0, finalH - 1]);
            perspectiveTransform = cv.getPerspectiveTransform(srcTri, dstTri);

            warped = new cv.Mat();
            // 文字/證件類影像用 INTER_CUBIC 內插，比 INTER_LINEAR 銳利
            cv.warpPerspective(src, warped, perspectiveTransform, new cv.Size(finalW, finalH), cv.INTER_CUBIC, cv.BORDER_CONSTANT, new cv.Scalar());

            const cornerRadii = params.filters.cleanEdges
                ? imageFilters.findRoundedCorners(warped, src, sortedPoints) : null;
            if (cornerRadii) imageFilters.removeEdgeLines(cv, warped, src, perspectiveTransform, cornerRadii);

            // 讓 UI 有機會呼吸，避免整條管線把主緒卡住
            const yieldToUI = () => new Promise(r => setTimeout(r, 0));

            await yieldToUI();
            if (isCancelled()) return 'cancelled';

            // --------------------------------------------------
            // 步驟 3a：自動白平衡 (Gray-world) — 讓紙張回到中性白
            // --------------------------------------------------
            if (params.filters.whiteBalance) {
                try {
                    imageFilters.whiteBalance(cv, warped);
                } catch (err) {
                    console.warn('白平衡失敗', err);
                }
            }

            await yieldToUI();

            // --------------------------------------------------
            // 步驟 3b：陰影 / 光場校正 — 估計背景光後除掉
            // --------------------------------------------------
            if (params.filters.shadow) {
                try {
                    imageFilters.removeShadow(cv, warped);
                } catch (err) {
                    console.warn('陰影校正失敗', err);
                }
            }

            await yieldToUI();

            // --------------------------------------------------
            // 步驟 3c：影像降噪 (bilateralFilter，保留邊緣)
            // --------------------------------------------------
            const denoiseVal = params.filters.denoise;
            if (denoiseVal > 0) {
                try {
                    cv.cvtColor(warped, warped, cv.COLOR_RGBA2RGB, 0);
                    const d = 5 + 2 * Math.floor(denoiseVal * 3); // 5, 7, 9, 11
                    const sigmaColor = 30 + denoiseVal * 60;
                    const sigmaSpace = 30 + denoiseVal * 60;
                    const denoisedMat = new cv.Mat();
                    cv.bilateralFilter(warped, denoisedMat, d, sigmaColor, sigmaSpace);
                    denoisedMat.copyTo(warped);
                    denoisedMat.delete();
                    cv.cvtColor(warped, warped, cv.COLOR_RGB2RGBA, 0);
                } catch (err) {
                    console.warn('bilateralFilter 降噪失敗，退回 medianBlur', err);
                    let ksize = 3 + 2 * Math.floor(denoiseVal * 3);
                    cv.cvtColor(warped, warped, cv.COLOR_RGBA2RGB, 0);
                    cv.medianBlur(warped, warped, ksize);
                    cv.cvtColor(warped, warped, cv.COLOR_RGB2RGBA, 0);
                }
            }

            // 取得各項濾鏡參數
            const { brightness: b, contrast: c, saturate: s, sharp, grayscale: isGrayscale, binarize: isBinarize } = params.filters;

            await yieldToUI();

            // --------------------------------------------------
            // 步驟 4：銳化處理 (真正的 Unsharp Mask：original + (original - blur) * amount)
            // --------------------------------------------------
            baseEnhanced = warped.clone();
            if (sharp > 0) {
                let blurred = null;
                try {
                    blurred = new cv.Mat();
                    cv.GaussianBlur(warped, blurred, new cv.Size(0, 0), 1.5, 1.5);
                    // amount = sharp (0~2)；base = 1 + amount，subtract weight = -amount
                    cv.addWeighted(warped, 1 + sharp, blurred, -sharp, 0, baseEnhanced);
                } catch (err) {
                    console.warn('unsharp mask 失敗', err);
                } finally {
                    disposeCvResources(blurred);
                }
            }

            // --------------------------------------------------
            // 步驟 5：飽顛度調整 (HSV 色彩空間轉換)
            // --------------------------------------------------
            tempImg = baseEnhanced.clone();
            if (s !== 1.0) {
                hsv = new cv.Mat();
                cv.cvtColor(baseEnhanced, hsv, cv.COLOR_RGBA2RGB); // 先確保轉為 RGB
                cv.cvtColor(hsv, hsv, cv.COLOR_RGB2HSV);
                channels = new cv.MatVector();
                cv.split(hsv, channels);
                saturationChannel = channels.get(1);
                saturationChannel.convertTo(saturationChannel, -1, s, 0);
                channels.set(1, saturationChannel);
                cv.merge(channels, hsv);
                cv.cvtColor(hsv, tempImg, cv.COLOR_HSV2RGB);
                cv.cvtColor(tempImg, tempImg, cv.COLOR_RGB2RGBA);
            }

            // --------------------------------------------------
            // 步驟 6：亮度與對比度調整 (Linear Transform)
            // --------------------------------------------------
            finalResult = tempImg.clone();
            if (b !== 1 || c !== 1) {
                // 只調 RGB（連 alpha 一起調，存 JPG 時會再變暗一次）；
                // 公式比照預覽用的 CSS brightness() → contrast()
                cv.cvtColor(finalResult, finalResult, cv.COLOR_RGBA2RGB);
                finalResult.convertTo(finalResult, -1, b, 0);
                finalResult.convertTo(finalResult, -1, c, 127.5 * (1 - c));
                cv.cvtColor(finalResult, finalResult, cv.COLOR_RGB2RGBA);
            }

            // --------------------------------------------------
            // 步驟 7：黑白化與自適應二值化 (Adaptive Thresholding)
            // --------------------------------------------------
            if (isGrayscale || isBinarize) {
                grayMat = new cv.Mat();
                cv.cvtColor(finalResult, grayMat, cv.COLOR_RGBA2GRAY, 0);
                if (isBinarize) imageFilters.binarize(cv, grayMat);
                cv.cvtColor(grayMat, finalResult, cv.COLOR_GRAY2RGBA, 0);
            }

            // --------------------------------------------------
            // 步驟 8：輸出結果至畫布與清理記憶體
            // --------------------------------------------------
            if (isCancelled()) return 'cancelled';
            if (cornerRadii) imageFilters.fillRoundedCorners(finalResult, cornerRadii);
            const outputCanvas = document.getElementById('offscreenCanvas');
            cv.imshow(outputCanvas, finalResult);
            const png = isBinarize && await imageFilters.encodeGrayPng(finalResult.data, finalResult.cols, finalResult.rows);
            const dataUrl = png ? await blobToDataURL(png) : outputCanvas.toDataURL('image/jpeg', 0.95);
            if (isCancelled()) return 'cancelled';
            await showResultCard({ dataUrl, width: finalW, height: finalH }, refilter, isCancelled);
            if (isCancelled()) return 'cancelled';
            appliedFilters = usedFilters;
            return 'done';

        } catch(err) {
            if (isCancelled()) return 'cancelled';
            console.error("OpenCV Processing Error:", err);
            showNotice("處理圖片時發生錯誤！");
            return 'failed';
        } finally {
            disposeCvResources(
                src, srcTri, dstTri, perspectiveTransform, warped, baseEnhanced,
                maxSharpened, sharpenKernel, tempImg, hsv, channels, saturationChannel,
                finalResult, grayMat
            );
            if (!isCancelled()) endProcessing();
        }
    }

    // ==========================================
    // 6. 檔案匯出與多頁 PDF 管理
    // ==========================================

    const formatBytes = bytes => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

    // ---------- 分享檔案 (Web Share API) ----------
    // 分享被拒絕 (NotAllowedError) 有兩種可能，處理方式不同：
    // 1. 檔案準備太久，離使用者點按已經隔了一段時間 → 把做好的檔案留著，請使用者按「分享」就能立刻分享
    // 2. 瀏覽器不允許分享這種檔案 → 再按幾次都沒用，直接改成下載
    let preparedShare = null; // { sources, file }
    function getPreparedShare(sources) {
        const matches = preparedShare?.sources.length === sources.length
            && sources.every((source, i) => source === preparedShare.sources[i]);
        return matches ? preparedShare.file : null;
    }

    // sources 用來判斷檔案內容是否相同；createFile() 回傳 File，使用者取消時回傳 null。
    // 回傳檔案是否已經交給使用者（分享或下載）
    async function shareFile(sources, createFile) {
        let file = null;
        let justClicked = false;
        try {
            const prepared = getPreparedShare(sources);
            preparedShare = null;
            file = prepared || await createFile();
            if (!file) return false;
            // 舊瀏覽器沒有 userActivation：檔案是上次就做好的，代表這次一按就分享
            justClicked = navigator.userActivation ? navigator.userActivation.isActive : !!prepared;
            await navigator.share({ files: [file] });
            return true;
        } catch (err) {
            if (err.name === 'AbortError') return false; // 使用者自己取消
            console.error('分享失敗', err);
            if (!file) {
                showNotice('檔案製作失敗，請稍後再試。');
                return false;
            }
            if (err.name === 'NotAllowedError' && !justClicked) {
                preparedShare = { sources, file };
                const shareNow = await askChoice('檔案準備好了。', [{ value: true, label: '分享' }]);
                return shareNow ? shareFile(sources, createFile) : false;
            }
            const kind = file.type === 'application/pdf' ? ' PDF' : '圖片';
            if (err.name === 'NotAllowedError') rememberRefusedShare(file.type);
            downloadBlob(file, file.name);
            showNotice(`這個瀏覽器無法直接分享${kind}，已改為下載「${file.name}」。\n`
                + '請到 LINE 或 Email 附加這個檔案；改用 Chrome 開啟本站，通常就能直接分享。');
            return true;
        }
    }

    // 用 Blob 網址下載，避免 data URL 過長時手機瀏覽器沒有反應
    function downloadBlob(blob, fileName) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000); // 太早釋放，有些手機瀏覽器會下載失敗
    }

    // 下載不會有畫面，要告訴使用者存好了、檔名是什麼
    const showSaved = fileName => showToast(`✓ 已儲存「${fileName}」`);

    function pdfToFile(pdf, name) {
        return new File([pdf.output('blob')], name, { type: 'application/pdf' });
    }

    const getScanFileName = extension => buildFileName(customFileName, '掃描', extension);

    function getResultDataUrl() {
        const src = document.getElementById('resultImage').src;
        return src.startsWith('data:image') || src.startsWith('blob:') ? src : '';
    }

    // 目前的結果做成使用者選的格式
    async function createResultFile(source, format, fileName, qualityName) {
        const dataUrl = await compressImage(source, qualityName, { asJpeg: format === 'jpg' });
        if (format === 'pdf') return pdfToFile(await createA4Pdf([await loadImageFromDataUrl(dataUrl)]), fileName);
        const blob = await (await fetch(dataUrl)).blob();
        return new File([blob], fileName, { type: 'image/jpeg' });
    }

    shareBtn.addEventListener('click', async () => {
        const dataUrl = getResultDataUrl();
        if (!dataUrl) return;
        const format = exportFormat, fileName = getScanFileName(format), qualityName = quality.get();
        const shared = await shareFile([fileName, qualityName, dataUrl], () => createResultFile(dataUrl, format, fileName, qualityName));
        if (shared && dataUrl === getResultDataUrl()) setResultSaved(true);
    });

    saveBtn.addEventListener('click', async () => {
        const dataUrl = getResultDataUrl();
        if (!dataUrl) return;
        const fileName = getScanFileName(exportFormat);
        try {
            downloadBlob(await createResultFile(dataUrl, exportFormat, fileName, quality.get()), fileName);
            showSaved(fileName);
            if (dataUrl === getResultDataUrl()) setResultSaved(true);
        } catch (err) {
            console.error('儲存失敗', err);
            showNotice('儲存時發生錯誤，請稍後再試。');
        }
    });

    // 處理加入多頁文件邏輯
    [addToPdfBtn, quickAddBtn].forEach(btn => btn.addEventListener('click', async () => {
        const dataUrl = getResultDataUrl();
        if (dataUrl && editingPage) return updateEditedPage(dataUrl);
        // 這時也可能已經匯出過多頁文件，所以加入前也要確認是不是同一份
        if (!dataUrl || !await chooseDocumentForNextPage()) return;

        pagesExported = false;
        pageSources.set(dataUrl, getPageSource());
        setPages([...state.pdfPages, dataUrl]);
        showToast(`已加入第 ${state.pdfPages.length} 頁`);
        setResultSaved(true);
        // 觸發右上角 badge 飛入動畫
        pdfCart?.classList.add('is-bumping');
        setTimeout(() => pdfCart?.classList.remove('is-bumping'), 500);

        // 退回首頁準備掃描下一張；一次選了好幾張時直接接著處理，用相機拍的直接拍下一頁
        const { fromCamera } = queue;
        finishPhoto();
        if (fromCamera) {
            cameraInput.click(); // 一定要緊接在點按之後，瀏覽器才會允許
            isShootingPages = true;
        }
    }));

    // ---------- 證件正反面 ----------
    cardSideDoneBtn.addEventListener('click', () => {
        const dataUrl = getResultDataUrl();
        if (!dataUrl) return;
        const { turns, original: { width, height } } = cleanResult;
        const side = { dataUrl, source: getPageSource(), ...(turns % 2 ? { width: height, height: width } : { width, height }) };
        if (editingPage) return updateEditedSide(side);
        cardMode.setCurrentSide(side, resultMarkup.watermark);
        setResultSaved(true);
        const hasNextPhoto = queue.waiting.length > 0;
        finishPhoto();
        // 一定要緊接在點按之後，瀏覽器才會允許打開相機
        if (!hasNextPhoto && cardMode.shouldContinueWithCamera()) cameraInput.click();
    });

    const cardSaveBtn = document.getElementById('cardSaveBtn'), cardShareBtn = document.getElementById('cardShareBtn');
    async function exportCard(deliver) {
        const sides = cardMode.getSides(), fileName = buildFileName(customFileName, '證件影本', 'pdf');
        const createFile = async () => pdfToFile(await createCardSheetPdf(await loadPages(sides.map(side => side.dataUrl))), fileName);
        cardSaveBtn.disabled = cardShareBtn.disabled = true;
        try {
            if (await deliver(createFile, fileName, sides)) cardMode.markExported(sides);
        } catch (err) {
            console.error('PDF 匯出失敗', err);
            showNotice('匯出 PDF 時發生錯誤，請稍後再試。');
        } finally {
            cardSaveBtn.disabled = cardShareBtn.disabled = false;
        }
    }
    cardSaveBtn.addEventListener('click', () => exportCard(async (createFile, fileName) => {
        downloadBlob(await createFile(), fileName);
        showSaved(fileName);
        return true;
    }));
    cardShareBtn.addEventListener('click', () => exportCard((createFile, fileName, sides) =>
        shareFile([fileName, quality.get(), ...sides.map(side => side.dataUrl)], createFile)));

    // 處理清空多頁文件邏輯
    [btnClearPdfCart, document.getElementById('btnPreviewClear')].forEach(btn => btn.addEventListener('click', async () => {
        if (!await askConfirm({ message: `要清空已掃描的 ${state.pdfPages.length} 頁嗎？清空後不能復原。`, confirm: '清空全部', cancel: '保留' })) return;
        dismissToastAction();
        setPages([]);
        setPreviewOpen(false);
        if (currentView() === 'home') resetFileNameForNextDocument();
    }));

    // ---------- 匯出 / 分享多頁文件 ----------
    // buttons 處理期間停用；busyButtons 另外顯示「處理中」
    const btnPreviewExportPdf = document.getElementById('btnPreviewExportPdf');
    const cardSheetButtons = [document.getElementById('btnCardSheet'), document.getElementById('btnPreviewCardSheet')];
    const pagesButtons = [btnGenerateMultiPdf, btnPreviewExportPdf, ...cardSheetButtons, ...sharePagesButtons];
    async function runPagesTask(busyButtons, task) {
        if (state.pdfPages.length === 0) return;
        const labels = busyButtons.map(btn => btn.textContent);
        pagesButtons.forEach(btn => { btn.disabled = true; });
        busyButtons.forEach(btn => { btn.textContent = '⏳ 處理中...'; });
        try {
            const pages = [...state.pdfPages];
            const done = await task(pages);
            // 處理途中又加入新的頁面時，新的那幾頁還沒匯出
            if (done && pages.length === state.pdfPages.length) {
                pagesExported = true;
                saveDraft(); // 刪除暫存
                exportedFileName = customFileName;
                appendToExported = false;
            }
        } catch (err) {
            console.error('PDF 匯出失敗', err);
            showNotice('匯出 PDF 時發生錯誤，請稍後再試。');
        } finally {
            pagesButtons.forEach(btn => { btn.disabled = false; });
            busyButtons.forEach((btn, i) => { btn.textContent = labels[i]; });
        }
    }

    // 依選好的檔案大小縮小，再交給 PDF
    const loadPages = async pages => Promise.all((await compressImages(pages, quality.get())).map(loadImageFromDataUrl));

    // 每頁一張 A4
    const createPagesPdf = async pages => createA4Pdf(await loadPages(pages));

    // ---------- 每一頁都加上同樣的浮水印 ----------
    document.getElementById('btnPagesWatermark').addEventListener('click', async () => {
        const sources = state.pdfPages.map(page => pageSources.get(page));
        const first = sources.find(source => !source.isBaked); // 用第一個可以更換的頁面預覽
        if (!first) return showNotice('這些頁面在重新打開 App 之前就加了浮水印，不能更換。要更換請重拍。');
        try {
            const { clean } = await renderResult(first.original, first.turns, createEmptyMarkup());
            const watermark = documentWatermark || first.markup.watermark;
            await markupEditor.openForPages(clean.dataUrl, { boxes: first.markup.boxes, watermark }, { count: sources.length, apply: applyWatermarkToPages });
        } catch (err) {
            console.error('無法開啟浮水印', err);
            showNotice('無法開啟浮水印，請再試一次。');
        }
    });

    // 全部做好才一起換掉，途中取消或失敗時每一頁都維持原樣
    async function applyWatermarkToPages(watermark, { onProgress, isCancelled }) {
        const pages = [], sources = new Map(), kept = [];
        for (const [i, page] of state.pdfPages.entries()) {
            onProgress(i + 1);
            const source = pageSources.get(page), { boxes, watermark: current } = source.markup;
            const isSame = watermark.text ? JSON.stringify(current) === JSON.stringify(watermark) : !current.text;
            if (isSame || source.isBaked) {
                if (!isSame) kept.push(i + 1);
                pages.push(page);
                continue;
            }
            const markup = { boxes, watermark: { ...watermark } };
            const { shown } = await renderResult(source.original, source.turns, markup);
            if (isCancelled()) return;
            pages.push(shown.dataUrl);
            sources.set(shown.dataUrl, { ...source, markup });
        }
        documentWatermark = watermark.text ? { ...watermark } : null;
        if (sources.size) pagesExported = false; // 內容變了，要重新匯出
        sources.forEach((source, page) => pageSources.set(page, source));
        dismissToastAction(); // 刪除的那一頁沒有新的浮水印，不能再復原
        setPages(pages);
        renderPdfPreview();
        const done = pages.length - kept.length;
        showToast(watermark.text ? `${done} 頁都有浮水印了` : `已移除 ${done} 頁的浮水印`);
        if (kept.length) showNotice(`第 ${kept.join('、')} 頁的浮水印是重新打開 App 之前加的，不能更換，維持原樣。要更換請重拍。`);
    }

    // 證件拼版：每 2 頁拼成一張 A4（上正面、下反面，實際大小）。使用者取消時回傳 null
    async function createConfirmedCardSheetPdf(pages) {
        const images = await loadPages(pages);
        const warnings = [];
        const notCards = images.flatMap((img, i) => (isCardShaped(img) ? [] : [i + 1]));
        if (notCards.length) {
            warnings.push(`第 ${notCards.join('、')} 頁不像證件或名片的比例，會縮小到卡片大小。`);
        }
        if (images.length % 2 === 1) {
            warnings.push(images.length === 1
                ? '目前只有 1 頁，拼版會只有正面。'
                : `共 ${images.length} 頁，最後一張 A4 會只有一面。`);
        }
        if (warnings.length && !await askConfirm({ message: warnings.join('\n'), confirm: '繼續拼版', keepsData: true })) return null;
        return createCardSheetPdf(images);
    }

    // defaultName：使用者沒有取名時的檔名
    function bindPagesPdf(createPdf, defaultName, exportButtons, shareButton) {
        const getFileName = () => buildFileName(customFileName, defaultName, 'pdf');
        exportButtons.forEach(btn => btn.addEventListener('click', () => runPagesTask(exportButtons, async (pages) => {
            const pdf = await createPdf(pages), fileName = getFileName();
            if (!pdf) return false;
            pdf.save(fileName);
            showSaved(fileName);
            return true;
        })));
        shareButton.addEventListener('click', () => runPagesTask([shareButton], (pages) => {
            const fileName = getFileName();
            return shareFile([fileName, quality.get(), ...pages], async () => {
                const pdf = await createPdf(pages);
                return pdf && pdfToFile(pdf, fileName);
            });
        }));
    }
    bindPagesPdf(createPagesPdf, '掃描文件', [btnGenerateMultiPdf, btnPreviewExportPdf], sharePagesButtons[0]);
    bindPagesPdf(createConfirmedCardSheetPdf, '證件影本', cardSheetButtons, sharePagesButtons[1]);

    // 頁面排序按鈕：HTML5 拖放在觸控裝置上不可靠，手機改用按鈕調整順序
    function createMoveButton(symbol, label, from, to) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pdf-move-btn';
        btn.textContent = symbol;
        btn.setAttribute('aria-label', `第 ${from + 1} 頁${label}`);
        btn.disabled = to < 0 || to >= state.pdfPages.length;
        btn.addEventListener('click', () => {
            const [page] = state.pdfPages.splice(from, 1);
            state.pdfPages.splice(to, 0, page);
            saveDraft();
            renderPdfPreview();
        });
        return btn;
    }

    // 直接刪除，幾秒內可以復原
    function deletePage(index) {
        const page = state.pdfPages[index], source = pageSources.get(page);
        const fileName = customFileName, wasExported = pagesExported, watermark = documentWatermark;
        setPages(state.pdfPages.filter((_, i) => i !== index));
        if (currentView() === 'home') resetFileNameForNextDocument();
        setPreviewOpen(state.pdfPages.length > 0);
        showToast(`已刪除第 ${index + 1} 頁`, {
            label: '復原',
            onClick: () => {
                const pages = [...state.pdfPages];
                pages.splice(index, 0, page);
                if (source) pageSources.set(page, source);
                pagesExported = wasExported && pagesExported;
                if (!customFileName) setCustomFileName(fileName);
                documentWatermark = watermark;
                setPages(pages);
                setPreviewOpen(true);
            }
        });
    }

    // 處理多頁文件預覽與刪除邏輯
    function renderPdfPreview() {
        pdfPreviewGallery.innerHTML = '';
        pdfPreviewActions.classList.toggle('is-hidden', state.pdfPages.length === 0);
        if (state.pdfPages.length === 0) {
            pdfPreviewEmpty.style.display = 'block';
        } else {
            pdfPreviewEmpty.style.display = 'none';
            state.pdfPages.forEach((dataUrl, index) => {
                const item = document.createElement('div');
                item.style.position = 'relative';
                item.style.border = '2px solid var(--border-color)'; // 加粗邊框，避免切換虛線時跳動
                item.style.borderRadius = '8px';
                item.style.overflow = 'hidden';
                item.style.backgroundColor = 'var(--card-bg)';
                item.style.cursor = 'grab'; // 提示這是一個可抓取的物件
                item.draggable = true; // 啟用 HTML5 原生拖曳功能

                const img = document.createElement('img');
                img.src = dataUrl;
                img.alt = `放大第 ${index + 1} 頁`;
                img.className = 'pdf-page-image';
                makeImageButton(img, () => openResultViewer(dataUrl, undefined, index));

                const pageNum = document.createElement('div');
                pageNum.style.display = 'flex';
                pageNum.style.alignItems = 'center';
                pageNum.style.justifyContent = 'space-between';
                const pageLabel = document.createElement('span');
                pageLabel.textContent = `第 ${index + 1} 頁`;
                pageNum.append(
                    createMoveButton('◀', '往前移', index, index - 1),
                    pageLabel,
                    createMoveButton('▶', '往後移', index, index + 1)
                );
                pageNum.style.backgroundColor = 'var(--hint-bg)';
                pageNum.style.fontSize = '0.85rem';
                pageNum.style.fontWeight = 'bold';
                pageNum.style.color = 'var(--text-main)';

                const delBtn = document.createElement('button');
                delBtn.innerHTML = '🗑️';
                delBtn.setAttribute('aria-label', `刪除第 ${index + 1} 頁`);
                delBtn.className = 'pdf-delete-btn';

                delBtn.addEventListener('click', () => deletePage(index));

                // --- 拖曳排序事件監聽 ---
                item.addEventListener('dragstart', (e) => {
                    state.draggedPdfIndex = index;
                    e.dataTransfer.effectAllowed = 'move';
                    // 使用 setTimeout 讓半透明效果只套用在原地，不影響跟著游標移動的殘影
                    setTimeout(() => item.style.opacity = '0.4', 0);
                });

                item.addEventListener('dragover', (e) => {
                    e.preventDefault(); // 必須阻止預設行為才能觸發 drop
                    item.style.borderColor = '#007bff';
                    item.style.borderStyle = 'dashed';
                });

                item.addEventListener('dragleave', () => {
                    item.style.borderColor = 'var(--border-color)';
                    item.style.borderStyle = 'solid';
                });

                item.addEventListener('drop', (e) => {
                    e.preventDefault();
                    if (state.draggedPdfIndex !== null && state.draggedPdfIndex !== index) {
                        // 從陣列中抽出被拖曳的項目，並插入到新的索引位置
                        const draggedPage = state.pdfPages.splice(state.draggedPdfIndex, 1)[0];
                        state.pdfPages.splice(index, 0, draggedPage);
                        saveDraft();
                    }
                });

                item.addEventListener('dragend', () => {
                    state.draggedPdfIndex = null;
                    renderPdfPreview(); // 拖曳結束後，無論有沒有改變順序，都重新渲染以重置樣式
                });

                item.appendChild(img);
                item.appendChild(pageNum);
                item.appendChild(delBtn);
                pdfPreviewGallery.appendChild(item);
            });
            const addButton = document.createElement('button');
            addButton.id = 'addPageBtn';
            addButton.type = 'button';
            addButton.className = 'pdf-add-page';
            addButton.innerHTML = '<span aria-hidden="true">＋</span>加一頁';
            addButton.addEventListener('click', addPages);
            pdfPreviewGallery.appendChild(addButton);
        }
    }

    btnPreviewPdfCart.addEventListener('click', () => setPreviewOpen(true));
    btnClosePreview.addEventListener('click', () => setPreviewOpen(false));

    // 匯出畫面
    toExportBtn.addEventListener('click', () => {
        exportImage.src = getResultDataUrl();
        document.getElementById('exportMeta').textContent = '\u00a0'; // 先佔好位置，圖片才不會跳動
        showView('export');
        renderExport();
    });
    document.getElementById('backToAdjustBtn').addEventListener('click', () => showView('result'));

    // 處理重新調整邏輯
    reeditBtn.addEventListener('click', backToEditor);

    // 處理重拍/退回首頁邏輯
    btnRetake.addEventListener('click', () => {
        if (editingPage) cancelPageEdit();
        else leaveEditor();
    });

    // 點結果圖放大檢視文字細節，再點一下關閉
    for (const id of ['resultImage', 'exportImage']) {
        document.getElementById(id).addEventListener('click', ({ currentTarget, clientX, clientY }) => {
            const rect = currentTarget.getBoundingClientRect();
            openResultViewer(currentTarget.src, { x: (clientX - rect.left) / rect.width, y: (clientY - rect.top) / rect.height });
        });
    }
    viewerImage.addEventListener('click', ({ clientX, clientY }) => {
        if (viewerPage === null) return closeResultViewer();
        const rect = viewerImage.getBoundingClientRect();
        setViewerZoom(!viewerZoomed, { x: (clientX - rect.left) / rect.width, y: (clientY - rect.top) / rect.height });
    });
    document.getElementById('retakePageBtn').addEventListener('click', () => retakePage(viewerPage));
    document.getElementById('editPageBtn').addEventListener('click', () => editPage(viewerPage));
    document.getElementById('cancelEditBtn').addEventListener('click', cancelPageEdit);
    document.getElementById('resultViewerClose').addEventListener('click', closeResultViewer);

    // 匯出畫面「下一張」：回到首頁繼續掃描下一份文件；若尚未保存則先確認
    const btnNextScan = document.getElementById('btnNextScan');
    if (btnNextScan) {
        btnNextScan.addEventListener('click', () => {
            runAfterConfirm(resultSaved ? null
                : { message: '這張還沒儲存、分享或加入多頁，直接下一張就沒了。', confirm: '放棄這張', cancel: '留在這裡' }, finishPhoto);
        });
    }

    // ---------- 長按 App 圖示的捷徑 ----------
    function runShortcut(action) {
        if (action === 'card' && cardMode.isActive()) return;
        const isBusy = markupEditor.isOpen() || isChoiceOpen() || currentView() === 'editor' || !!editingPage
            || queue.waiting.length > 0 || hasUnsavedResult();
        if (isBusy) return showToast('目前這張還沒完成，先處理完再換');
        if (action === 'card') cardMode.start();
        else if (action === 'scan' && (!cardMode.isActive() || cardMode.requestExit())) goHome();
    }

    // 證件會切換到證件模式，所以最後才問。上次沒完成的都問過之後，才處理捷徑；「拍文件」本來就在首頁
    restorePagesDraft().then(restoreCardDraft).then(() => {
        if (shortcuts.initialAction === 'card') runShortcut('card');
        shortcuts.listen(runShortcut);
    });

    return {
        onOpenCvReady,
        onOpenCvError,
        onOpenCvSlow,
        getUnsavedWork,
        disableUnloadWarning
    };
}
