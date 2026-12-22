import { createAppState } from './state.js';
import { waitForPaint, setStatusPanel, hideStatusPanel } from './ui.js';
import { prepareImageFile } from './image-loader.js';
import { getJsPdfConstructor, loadImageFromDataUrl, isCardShaped, createCardSheetPdf } from './pdf-export.js';
import { detectAspectRatio } from './aspect-ratio.js';
import { disposeCvResources, createDetectionMatFromImage } from './detection/opencv.js';
import { supportsCanvasFilter, isNeutralFilter, renderFiltered } from './preview-filter.js';
import { estimateBlurSigma } from './sharpness.js';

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
    const downloadJpgBtn = document.getElementById('downloadJpgBtn');
    const addToPdfBtn = document.getElementById('addToPdfBtn');
    const downloadPdfBtn = document.getElementById('downloadPdfBtn');
    const shareBtn = document.getElementById('shareBtn');
    const reeditBtn = document.getElementById('reeditBtn');
    const btnRotate = document.getElementById('btnRotate');
    const floatingControls = document.getElementById('floatingControls');
    const openFiltersBtn = document.getElementById('openFiltersBtn');
    const closeFiltersBtn = document.getElementById('closeFiltersBtn');
    const resetFiltersBtn = document.getElementById('resetFiltersBtn');
    const pdfCart = document.getElementById('pdfCart');
    const pdfPageCount = document.getElementById('pdfPageCount');
    const btnClearPdfCart = document.getElementById('btnClearPdfCart');
    const btnGenerateMultiPdf = document.getElementById('btnGenerateMultiPdf');
    const btnPreviewPdfCart = document.getElementById('btnPreviewPdfCart');
    const cardSheetButtons = [document.getElementById('btnCardSheet'), document.getElementById('btnPreviewCardSheet')];
    const pdfPreviewActions = document.getElementById('pdfPreviewActions');
    const pdfPreviewModal = document.getElementById('pdfPreviewModal');
    const btnClosePreview = document.getElementById('btnClosePreview');
    const pdfPreviewGallery = document.getElementById('pdfPreviewGallery');
    const pdfPreviewEmpty = document.getElementById('pdfPreviewEmpty');
    const btnRetake = document.getElementById('btnRetake');
    const btnUndo = document.getElementById('btnUndo');
    const btnRedo = document.getElementById('btnRedo');
    const uploadButtons = Array.from(uploadCard.querySelectorAll('button'));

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
    function detectionAlgoLabel(algo) {
        switch (algo) {
            case 'auto': return '自動 (三演算法擇優)';
            case 'ransac': return 'RANSAC 雜訊多';
            case 'canny-contour': return 'Canny + 輪廓';
            case 'canny-hough': return 'Canny + Hough 直邊';
            default: return '自動';
        }
    }
    const detectionAlgoGroup = document.getElementById('detectionAlgo');
    if (detectionAlgoGroup) {
        const algoButtons = Array.from(detectionAlgoGroup.querySelectorAll('.algo-btn'));
        algoButtons.forEach(btn => {
            btn.addEventListener('click', async () => {
                const algo = btn.dataset.algo || 'auto';
                // 若已有手動微調，切換前先跟使用者確認
                if (pointsDirty && algo !== currentDetectionAlgo) {
                    const proceed = window.confirm('切換演算法會蓋掉你目前的手動微調，確定要重新偵測嗎？');
                    if (!proceed) return;
                }
                algoButtons.forEach(b => {
                    const isActive = b === btn;
                    b.classList.toggle('is-active', isActive);
                    b.setAttribute('aria-checked', String(isActive));
                });
                currentDetectionAlgo = algo;
                if (!imageObj.width) return;
                setImageAnalysisStatus('正在重新偵測', `正在使用「${detectionAlgoLabel(algo)}」重新抓取邊界。`);
                await waitForPaint();
                const ok = await runDetectionByAlgo(algo);
                if (ok) {
                    pointsDirty = false;
                    savePointsState();
                    finishImageAnalysisStatus('已依所選演算法重新定位邊界。');
                    showAlgoChip(algo);
                } else {
                    finishImageAnalysisStatus('該演算法在此照片上找不到明顯邊界，可以試試其他演算法或手動調整。');
                }
            });
        });
    }

    // 顯示「本次由 ○○ 定位成功」浮動 chip
    function showAlgoChip(algo) {
        let chip = document.getElementById('algoResultChip');
        if (!chip) {
            chip = document.createElement('div');
            chip.id = 'algoResultChip';
            chip.className = 'algo-chip';
            document.querySelector('#editorCard .canvas-container')?.appendChild(chip);
        }
        chip.textContent = `已用 ${detectionAlgoLabel(algo)} 定位`;
        chip.classList.add('is-visible');
    }
    function hideAlgoChip() {
        const chip = document.getElementById('algoResultChip');
        if (chip) chip.classList.remove('is-visible');
    }

    btnCamera.addEventListener('click', () => cameraInput.click());
    btnGallery.addEventListener('click', () => galleryInput.click());

    function setImagePrepStatus(title, message) {
        setStatusPanel(imagePrepStatus, imagePrepTitle, imagePrepMessage, title, message);
        uploadButtons.forEach(button => { button.disabled = true; });
    }

    function hideImagePrepStatus() {
        hideStatusPanel(imagePrepStatus);
        uploadButtons.forEach(button => { button.disabled = false; });
    }

    function setImageAnalysisStatus(title, message, state = 'loading') {
        setStatusPanel(imageAnalysisStatus, imageAnalysisTitle, imageAnalysisMessage, title, message, state);
    }

    function hideImageAnalysisStatus() {
        hideStatusPanel(imageAnalysisStatus);
    }

    function finishImageAnalysisStatus(message) {
        setImageAnalysisStatus('分析完成', message, 'done');
        setTimeout(() => {
            hideImageAnalysisStatus();
        }, 1200);
    }

    // ==========================================
    // 2. 全域狀態變數 (Global State)
    // ==========================================
    const state = createAppState();

    // 右下角浮動 badge：只在有多頁時出現；點按 badge 開合動作選單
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

    function hasUnsavedResult() {
        return document.getElementById('resultCard').style.display === 'block' && !resultSaved;
    }

    // 重新載入頁面會遺失的內容（掃描結果只存在記憶體裡）；沒有則回傳空字串
    function getUnsavedWork() {
        const items = [];
        if (state.pdfPages.length) items.push(`已加入的 ${state.pdfPages.length} 頁文件`);
        if (hasUnsavedResult()) items.push('目前這張還沒保存的結果');
        return items.join('和');
    }

    // 關閉或重新整理前提醒；文字由瀏覽器決定，不能自訂。
    // 多頁文件匯出過就不再提醒，之後又加入新的頁面才會恢復
    let unloadWarningEnabled = true;
    window.addEventListener('beforeunload', (e) => {
        const hasUnexportedPages = state.pdfPages.length > 0 && !pagesExported;
        if (!unloadWarningEnabled || (!hasUnexportedPages && !hasUnsavedResult())) return;
        e.preventDefault();
        e.returnValue = ''; // 舊版瀏覽器需要
    });
    // 使用者已經在 App 內確認過要重新載入（例如套用更新），不要再問第二次
    function disableUnloadWarning() {
        unloadWarningEnabled = false;
    }

    function updatePdfCartVisibility() {
        // 編輯頁滿版時 badge 會擠到裁切按鈕；只在首頁 / 結果頁顯示
        const editorActive = document.getElementById('editorCard').style.display === 'block';
        document.body.classList.toggle('editor-active', editorActive);
        const shouldShow = state.pdfPages.length > 0 && !editorActive;
        pdfCart.classList.toggle('is-hidden', !shouldShow);
        if (!shouldShow) closePdfBadgeMenu();
    }

    // 檢查瀏覽器是否支援 Web Share API，若支援則顯示分享按鈕
    if (navigator.share) {
        shareBtn.classList.remove('is-hidden');
    }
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

        return `已為避免手機記憶體不足，將原圖 ${formatDimensions(state.sourceImageInfo.originalWidth, state.sourceImageInfo.originalHeight)} 預縮到 ${formatDimensions(state.sourceImageInfo.workingWidth, state.sourceImageInfo.workingHeight)}；「目前載入畫質」會以這個尺寸裁切。`;
    }

    function updateSourceQualityNotice() {
        const message = getSourceQualityMessage();
        ['sourceImageNotice', 'resultSourceInfo'].forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            el.textContent = message;
            el.style.display = message ? 'block' : 'none';
        });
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
        if (minMarginRatio < 0.01) {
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

    // 把自動判斷的結果寫在選項上，裁切前就看得到
    function updateAutoRatioLabel() {
        const label = points.length === 4 && imageObj.width
            ? detectAspectRatio(points, imageObj.width, imageObj.height).label : '';
        aspectRatioSelect.querySelector('option[value="auto"]').textContent = label ? `🎯 自動：${label}` : '🎯 自動比例';
    }

    function updateQualityCheckNotice() {
        updateAutoRatioLabel();
        const issues = [...state.imageQualityIssues, ...getCropQualityIssues()];
        const hasIssues = issues.length > 0;
        const message = hasIssues
            ? `品質提醒：${issues.join(' ')}`
            : '品質檢查通過：未發現明顯模糊、曝光或裁切框問題。';

        ['qualityCheckNotice', 'resultQualityInfo'].forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            el.textContent = message;
            el.classList.toggle('warning', hasIssues);
            el.classList.toggle('ok', !hasIssues);
            el.style.display = 'block';
        });
    }

    let points = []; // [{x, y}, {x, y}, {x, y}, {x, y}]
    let draggingIdx = -1;
    let selectedIdx = 0; // 紀錄目前被選中的點（供方向鍵微調使用）
    let isDragging = false; // 紀錄是否真的有發生拖曳移動
    let draggingEdgeIdx = -1; // 紀錄目前正在拖拉的「邊」
    let selectedEdgeIdx = -1; // 紀錄目前被選中的「邊」
    let lastEdgeDragPoint = null; // 紀錄邊緣拖曳的上一幀座標

    // 兩段式操作：第一次點只選取，再點同一個控制點才允許拖曳。
    // armed 的值代表「已進入待拖曳狀態」的角點 / 邊索引，避免手指一下按錯把點推開。
    let armedDragIdx = -1;
    let armedDragEdgeIdx = -1;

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
            armedDragIdx = -1;
            armedDragEdgeIdx = -1;
            hideSnapToast();
            drawCanvas(); updateUndoRedoUI(); updateQualityCheckNotice();
        }
    });
    btnRedo.addEventListener('click', () => {
        if (historyIndex < pointsHistory.length - 1) {
            historyIndex++;
            points = JSON.parse(JSON.stringify(pointsHistory[historyIndex]));
            armedDragIdx = -1;
            armedDragEdgeIdx = -1;
            hideSnapToast();
            drawCanvas(); updateUndoRedoUI(); updateQualityCheckNotice();
        }
    });

    /**
     * 更新濾鏡狀態提示 (若有調整且面板收起時，顯示「已套用濾鏡」)
     */
    function updateFilterHint() {
        const b = document.getElementById('slider_b').value;
        const c = document.getElementById('slider_c').value;
        const s = document.getElementById('slider_s').value;
        const sharp = document.getElementById('slider_sharp').value;
        const denoise = document.getElementById('slider_denoise').value;
        const isGrayscale = document.getElementById('chkGrayscale').checked;
        const isBinarize = document.getElementById('chkBinarize').checked;
        const isShadow = document.getElementById('chkShadow')?.checked;
        const isWB = document.getElementById('chkWhiteBalance')?.checked;
        const isModified = (b !== '100' || c !== '100' || s !== '100' || sharp !== '100' || denoise !== '0' || isGrayscale || isBinarize || isShadow || isWB);
        const isPanelHidden = !floatingControls.classList.contains('visible');
        document.getElementById('filterActiveHint').style.display = (isModified && isPanelHidden) ? 'block' : 'none';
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
    let lastPanPoint = null;

    function updateCanvasTransform() {
        canvas.style.transform = `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`;
    }

    function resetTransform() {
        transform = { scale: 1, x: 0, y: 0 };
        updateCanvasTransform();
    }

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
        if (document.getElementById('editorCard').style.display !== 'block') return;
        processBtn.disabled = !cvReady;
        if (processBtnLabel) {
            processBtnLabel.textContent = cvReady ? '裁切圖片' : '影像引擎載入中';
        }
    }

    async function runPendingOpenCvAutoDetect() {
        if (!pendingOpenCvAutoDetect || !allowDeferredAutoDetect || !cvReady) return;
        if (document.getElementById('editorCard').style.display !== 'block') return;

        pendingOpenCvAutoDetect = false;
        allowDeferredAutoDetect = false;
        setImageAnalysisStatus('正在尋找邊界', '影像引擎已載入，正在自動抓取文件邊界。');
        await waitForPaint();

        const ok = await runDetectionByAlgo();
        if (ok) {
            pointsDirty = false;
            showAlgoChip(getCurrentDetectionAlgo());
            savePointsState();
            finishImageAnalysisStatus('已自動定位邊界，可以微調角點或直接裁切。');
        } else {
            updateQualityCheckNotice();
            finishImageAnalysisStatus('圖片已載入，可以手動調整角點。');
        }
    }

    function onOpenCvReady() {
        cvReady = true;
        updateEngineStatus();
        updateProcessButtonState();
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

    // 更新滑桿數字顯示
    ['b', 'c', 's', 'sharp', 'denoise'].forEach(id => {
        const slider = document.getElementById(`slider_${id}`);
        const valSpan = document.getElementById(`val_${id}`);
        slider.addEventListener('input', (e) => {
            let val = e.target.value;
            if (id !== 'b') val = (val / 100).toFixed(1);
            valSpan.textContent = val;
            drawCanvas(); // 拉動滑桿時即時重繪預覽
            updateFilterHint();
        });
    });

    // 核取方塊改變時也即時重繪預覽
    document.getElementById('chkGrayscale').addEventListener('change', () => {
        drawCanvas();
        updateFilterHint();
    });
    document.getElementById('chkBinarize').addEventListener('change', () => {
        drawCanvas();
        updateFilterHint();
    });
    const chkShadow = document.getElementById('chkShadow');
    const chkWhiteBalance = document.getElementById('chkWhiteBalance');
    chkShadow?.addEventListener('change', updateFilterHint);
    chkWhiteBalance?.addEventListener('change', updateFilterHint);

    // 將濾鏡重置邏輯獨立出來
    const resetFilters = () => {
        const defaults = { 'b': { val: 100, text: '100' }, 'c': { val: 100, text: '1.0' }, 's': { val: 100, text: '1.0' }, 'sharp': { val: 100, text: '1.0' }, 'denoise': { val: 0, text: '0.0' } };
        for (const id in defaults) {
            document.getElementById(`slider_${id}`).value = defaults[id].val;
            document.getElementById(`val_${id}`).textContent = defaults[id].text;
        }
        document.getElementById('chkGrayscale').checked = false;
        document.getElementById('chkBinarize').checked = false;
        const shadowEl = document.getElementById('chkShadow');
        const wbEl = document.getElementById('chkWhiteBalance');
        if (shadowEl) shadowEl.checked = false;
        if (wbEl) wbEl.checked = false;
        drawCanvas(); // 重繪畫布以取消濾鏡效果
        updateFilterHint();
    };

    // 裁切框重置 / 主畫面濾鏡重置按鈕已移除；濾鏡重置仍保留在懸浮面板中的 resetFiltersBtn

    // 追蹤角點是否已被手動調整過，供 rotate / 切演算法時警告使用
    let pointsDirty = false;

    // 追蹤本張結果是否已被下載 / 加入多頁 / 分享，供「下一張」提示避免資料遺失
    let resultSaved = false;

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
            armedDragIdx = -1;
            armedDragEdgeIdx = -1;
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

    // 首次進編輯器顯示兩段式操作教學氣泡，收在 localStorage
    function showFirstTimeTutorialIfNeeded() {
        try {
            if (localStorage.getItem('nudgeTutorialSeen') === '1') return;
        } catch (_) { return; }
        const tip = document.getElementById('firstTimeTip');
        const closeBtn = document.getElementById('firstTimeTipClose');
        if (!tip || !closeBtn) return;
        tip.classList.remove('is-hidden');
        const dismiss = () => {
            tip.classList.add('is-hidden');
            try { localStorage.setItem('nudgeTutorialSeen', '1'); } catch (_) {}
        };
        closeBtn.addEventListener('click', dismiss, { once: true });
    }

    // 懸浮面板重置按鈕：僅重置濾鏡
    resetFiltersBtn.addEventListener('click', resetFilters);

    // 處理濾鏡面板的展開與收起
    openFiltersBtn.addEventListener('click', () => {
        floatingControls.classList.add('visible');
        document.body.classList.add('controls-visible');
        updateFilterHint();
    });
    closeFiltersBtn.addEventListener('click', () => {
        floatingControls.classList.remove('visible');
        document.body.classList.remove('controls-visible');
        updateFilterHint();
    });

    // 將圖片載入完成的邏輯獨立出來，以便旋轉後能重複使用
    imageObj.onload = async () => {
        revokeCurrentImageObjectUrl();

        setImagePrepStatus('正在開啟編輯器', '正在建立裁切框與檢查圖片品質。');
        await waitForPaint();

        canvas.width = imageObj.width;
        canvas.height = imageObj.height;
        softwarePreview.key = null; // 換了圖片，舊的預覽快取作廢
        uploadCard.style.display = 'none'; // 隱藏首頁區塊，節省空間
        editorCard.style.display = 'block';
        showFirstTimeTutorialIfNeeded();
        document.getElementById('resultCard').style.display = 'none';
        hideImagePrepStatus();
        updatePdfCartVisibility();

        resetTransform(); // 載入新圖片時重置縮放狀態

        // 給預設的 4 個點 (內縮 10%)
        const w = imageObj.width, h = imageObj.height;
        const m = Math.min(w, h) * 0.1;
        points = [ {x: m, y: m}, {x: w-m, y: m}, {x: w-m, y: h-m}, {x: m, y: h-m} ];
        selectedIdx = 0; // 預設選取第一個點
        selectedEdgeIdx = -1;
        armedDragIdx = -1;
        armedDragEdgeIdx = -1;
        allowDeferredAutoDetect = true;
        pendingOpenCvAutoDetect = false;
        drawCanvas();
        updateFilterHint(); // 載入新圖時重置提示
        updateSourceQualityNotice();
        state.imageQualityIssues = analyzeImageQuality();

        setImageAnalysisStatus('正在分析圖片', '正在自動抓取文件邊界，完成後會顯示可調整的角點。');
        await waitForPaint();

        // 依使用者選擇的演算法執行自動偵測；影像引擎尚未就緒時延後執行
        pointsDirty = false;
        hideAlgoChip();
        let autoDetected = false;
        if (cvReady) {
            setImageAnalysisStatus('正在尋找邊界', '正在使用所選演算法抓取文件邊界。');
            await waitForPaint();
            autoDetected = await runDetectionByAlgo();
            if (autoDetected) showAlgoChip(getCurrentDetectionAlgo());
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
            finishImageAnalysisStatus(autoDetected ? '已自動定位邊界，可以微調角點或直接裁切。' : '圖片已載入，可以手動調整角點。');
        }
    };

    imageObj.onerror = () => {
        hideImagePrepStatus();
        hideImageAnalysisStatus();
        alert('圖片載入失敗，請重新選取照片。');
    };

    // 處理照片選擇的共用邏輯 (加入記憶體防護預縮放)
    const handleFileSelect = async (e) => {
        if (!e.target.files[0]) return;
        let file = e.target.files[0];
        cancelProcessing();

        setImagePrepStatus('正在讀取圖片', '已收到照片，正在解碼並準備預覽。');
        await waitForPaint();

        try {
            const result = await prepareImageFile(file, {
                getSourceImageMaxDimension,
                setStatus: setImagePrepStatus,
                waitForPaint,
                formatDimensions
            });
            state.sourceImageInfo = result.sourceImageInfo;
            state.currentFile = result.file;
            setImageSourceFromFile(state.currentFile);
        } catch (err) {
            console.error('圖片準備失敗', err);
            hideImagePrepStatus();
            alert('圖片準備失敗，請重新選取照片。');
        }

        // 清空 input，確保即使重複選取同一張照片也能觸發更新
        e.target.value = '';
    };

    cameraInput.addEventListener('change', handleFileSelect);
    galleryInput.addEventListener('change', handleFileSelect);

    // 手機版專用：透過按鈕主動讀取剪貼簿 API；不支援 clipboard.read 就整顆按鈕隱藏，避免使用者點了報錯
    const btnPaste = document.getElementById('btnPaste');
    if (btnPaste && navigator.clipboard?.read) {
        btnPaste.classList.remove('is-hidden');
    }
    if (btnPaste) {
        btnPaste.addEventListener('click', async () => {
            try {
                const clipboardItems = await navigator.clipboard.read();
                let foundImage = false;
                for (const clipboardItem of clipboardItems) {
                    for (const type of clipboardItem.types) {
                        if (type.startsWith('image/')) {
                            const blob = await clipboardItem.getType(type);
                            const file = new File([blob], "pasted_image.jpg", { type: type });
                            handleFileSelect({ target: { files: [file], value: '' } });
                            foundImage = true;
                            break;
                        }
                    }
                    if (foundImage) break;
                }
                if (!foundImage) {
                    alert('剪貼簿中沒有找到圖片喔！請先複製一張圖片再試一次。');
                }
            } catch (err) {
                console.error('讀取剪貼簿失敗:', err);
                alert('無法讀取剪貼簿。請確保網頁處於 HTTPS 安全連線，並允許剪貼簿讀取權限。');
            }
        });
    }

    // 貼上會直接換掉目前的畫面，有還沒保存的內容時先確認
    function confirmReplaceByPaste() {
        if (hasUnsavedResult()) {
            return window.confirm('這張還沒下載也沒加入多頁，貼上新圖片就沒了。要繼續嗎？');
        }
        if (pointsDirty && document.getElementById('editorCard').style.display === 'block') {
            return window.confirm('貼上新圖片會換掉目前正在調整的照片。要繼續嗎？');
        }
        return true;
    }

    // 支援從剪貼簿貼上照片
    window.addEventListener('paste', (e) => {
        const items = (e.clipboardData || window.clipboardData).items;
        for (let i = 0; i < items.length; i++) {
            if (items[i].kind === 'file' && items[i].type.startsWith('image/')) {
                const file = items[i].getAsFile();
                if (!confirmReplaceByPaste()) break;
                handleFileSelect({ target: { files: [file], value: '' } }); // 模擬 input change 事件
                break; // 找到第一張圖片就停止並處理
            }
        }
    });

    // 處理圖片旋轉 90 度
    btnRotate.addEventListener('click', () => {
        if (!state.currentFile) return;
        // 旋轉後會重新自動偵測角點，若使用者已經手動微調過則先確認
        if (pointsDirty) {
            const proceed = window.confirm('旋轉會蓋掉你目前的手動微調，確定要旋轉嗎？');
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

    function orderQuadrilateral(quad) {
        const sums = quad.map(p => p.x + p.y);
        const diffs = quad.map(p => p.x - p.y);
        return [
            quad[sums.indexOf(Math.min(...sums))],
            quad[diffs.indexOf(Math.max(...diffs))],
            quad[sums.indexOf(Math.max(...sums))],
            quad[diffs.indexOf(Math.min(...diffs))]
        ];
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

    // 自適應 Canny 閾值：以灰階中位數近似的方式決定 low/high，適應不同光線
    function computeAdaptiveCannyThresholds(grayMat, sigma = 0.33) {
        try {
            const meanScalar = cv.mean(grayMat);
            const m = meanScalar[0];
            const lower = Math.max(0, Math.round((1 - sigma) * m));
            const upper = Math.min(255, Math.round((1 + sigma) * m));
            // 保證 upper > lower 至少 30
            return { lower, upper: Math.max(upper, lower + 30) };
        } catch (_) {
            return { lower: 50, upper: 150 };
        }
    }

    // 建立三演算法共用的前置處理管線
    // canny：指定邊緣門檻 { lower, upper }；不指定就依畫面亮度計算
    function preprocessForDetection(canny = null) {
        const targetSize = getDetectionTargetSize();
        const detectionInput = createDetectionMatFromImage(cv, imageObj, targetSize);
        const resized = detectionInput.mat;
        const ratio = detectionInput.ratio;
        const gray = new cv.Mat();
        cv.cvtColor(resized, gray, cv.COLOR_RGBA2GRAY, 0);
        const blur = new cv.Mat();
        cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
        const { lower, upper } = canny || computeAdaptiveCannyThresholds(blur);
        const edged = new cv.Mat();
        cv.Canny(blur, edged, lower, upper);
        return {
            resized, gray, blur, edged, ratio,
            w: resized.cols, h: resized.rows,
            cannyLow: lower, cannyHigh: upper
        };
    }

    // 對四邊形品質打分 (0~1)：角度接近 90 度、對邊長度接近、面積夠大、頂點順序有效
    function scoreQuad(quad, imgW, imgH) {
        if (!quad || quad.length !== 4) return 0;
        if (quad.some(p => !p || !Number.isFinite(p.x) || !Number.isFinite(p.y))) return 0;

        const uniqueCount = new Set(quad.map(p => `${Math.round(p.x)},${Math.round(p.y)}`)).size;
        if (uniqueCount < 4) return 0;

        const area = getPolygonArea(quad);
        const areaRatio = area / Math.max(1, imgW * imgH);
        if (areaRatio < 0.03 || areaRatio > 0.98) return 0;

        // 直角評分：四個內角接近 90° 越好
        let angleScoreSum = 0;
        for (let i = 0; i < 4; i++) {
            const p0 = quad[(i + 3) % 4];
            const p1 = quad[i];
            const p2 = quad[(i + 1) % 4];
            const v1x = p0.x - p1.x, v1y = p0.y - p1.y;
            const v2x = p2.x - p1.x, v2y = p2.y - p1.y;
            const denom = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) + 1e-6;
            const cos = (v1x * v2x + v1y * v2y) / denom;
            const ang = Math.acos(Math.max(-1, Math.min(1, cos)));
            angleScoreSum += 1 - Math.abs(ang - Math.PI / 2) / (Math.PI / 2);
        }
        const angleScore = Math.max(0, angleScoreSum / 4);

        // 對邊對稱評分：上下邊長度接近、左右邊長度接近
        const e01 = Math.hypot(quad[1].x - quad[0].x, quad[1].y - quad[0].y);
        const e12 = Math.hypot(quad[2].x - quad[1].x, quad[2].y - quad[1].y);
        const e23 = Math.hypot(quad[3].x - quad[2].x, quad[3].y - quad[2].y);
        const e30 = Math.hypot(quad[0].x - quad[3].x, quad[0].y - quad[3].y);
        const topBot = Math.min(e01, e23) / Math.max(1, Math.max(e01, e23));
        const leftRight = Math.min(e12, e30) / Math.max(1, Math.max(e12, e30));
        const symmetryScore = (topBot + leftRight) / 2;

        const areaScore = Math.min(1, areaRatio / 0.6);

        return angleScore * 0.45 + symmetryScore * 0.35 + areaScore * 0.20;
    }

    // 把小 canvas 座標的四邊形換算回原圖座標並排序
    function mapQuadToImageSpace(quad, ratio) {
        const mapped = quad.map(p => ({
            x: clampNumber(p.x * ratio, 0, imageObj.width),
            y: clampNumber(p.y * ratio, 0, imageObj.height)
        }));
        return orderQuadrilateral(mapped);
    }

    // 只呼叫用來把結果套用到 UI (不帶 ratio, 這裡的 quad 已經在原圖座標)
    function applyDetectionResult(quad) {
        if (!isUsableQuad(quad)) return false;
        points = quad;
        selectedIdx = 0;
        selectedEdgeIdx = -1;
        armedDragIdx = -1;
        armedDragEdgeIdx = -1;
        drawCanvas();
        return true;
    }

    // 兩條線段以直線延伸後的交點；平行則回傳 null
    function intersectLines(a, b) {
        const den = (a.x1 - a.x2) * (b.y1 - b.y2) - (a.y1 - a.y2) * (b.x1 - b.x2);
        if (Math.abs(den) < 1e-6) return null;
        const t = ((a.x1 - b.x1) * (b.y1 - b.y2) - (a.y1 - b.y1) * (b.x1 - b.x2)) / den;
        return { x: a.x1 + t * (a.x2 - a.x1), y: a.y1 + t * (a.y2 - a.y1) };
    }

    // 進階選線：把每條線用「法線距原點的 rho」+ 角度分箱去重，長度加權後回傳最外側四條
    function pickBorderLines(lines, imgW, imgH) {
        if (!lines || lines.length < 4) return null;

        // 給每條線加上長度與 rho / theta
        const enriched = lines.map(s => {
            const dx = s.x2 - s.x1;
            const dy = s.y2 - s.y1;
            const len = Math.hypot(dx, dy);
            // 以中心平移座標，讓 rho 有意義
            const cx = imgW / 2, cy = imgH / 2;
            let theta = Math.atan2(dy, dx); // 線段方向
            // 正規化至 [-PI/2, PI/2]
            while (theta < -Math.PI / 2) theta += Math.PI;
            while (theta > Math.PI / 2) theta -= Math.PI;
            // 直線 normal form：nx*x + ny*y = c
            const norm = Math.hypot(dx, dy) || 1;
            // 法線方向要統一（水平線朝下、垂直線朝右），rho 才能分辨上下 / 左右。
            // 否則梯形的左右邊傾斜方向相反時，rho 會同號而被當成同一條線
            const isHoriz = Math.abs(theta) < Math.PI / 4;
            const flip = (isHoriz ? dx : -dy) < 0 ? -1 : 1;
            const nx = flip * -dy / norm;
            const ny = flip * dx / norm;
            const c = nx * (s.x1 - cx) + ny * (s.y1 - cy);
            return { ...s, len, theta, rho: c, nx, ny };
        });

        // 分成水平群 (|theta| < 45°) 與垂直群
        const horiz = enriched.filter(s => Math.abs(s.theta) < Math.PI / 4);
        const vert = enriched.filter(s => Math.abs(s.theta) >= Math.PI / 4);
        if (horiz.length < 2 || vert.length < 2) return null;

        // 在同一群內對 rho 做 bucket 聚類（避免同一條實體邊被 Hough 拆成好幾段影響選外側）
        const bucketByRho = (group, bucketSize) => {
            const sorted = [...group].sort((a, b) => a.rho - b.rho);
            const buckets = [];
            for (const s of sorted) {
                const last = buckets[buckets.length - 1];
                if (last && Math.abs(s.rho - last.rho) < bucketSize) {
                    // 用長度加權更新 rho / theta
                    const newLen = last.len + s.len;
                    last.rho = (last.rho * last.len + s.rho * s.len) / newLen;
                    last.theta = (last.theta * last.len + s.theta * s.len) / newLen;
                    last.len = newLen;
                    last.lines.push(s);
                    // 更新代表線段為長度加權的中線
                } else {
                    buckets.push({ rho: s.rho, theta: s.theta, len: s.len, lines: [s] });
                }
            }
            return buckets;
        };

        const bucketPx = Math.max(6, Math.round(Math.min(imgW, imgH) * 0.02));
        const hBuckets = bucketByRho(horiz, bucketPx);
        const vBuckets = bucketByRho(vert, bucketPx);
        if (hBuckets.length < 2 || vBuckets.length < 2) return null;

        // 對每群，依 rho 排序後取最外側兩條；若同群數量多，僅選在其極端 25% 內、長度加權最重的線
        const outerPair = (buckets) => {
            buckets.sort((a, b) => a.rho - b.rho);
            const min = buckets[0].rho, max = buckets[buckets.length - 1].rho;
            const range = Math.max(1e-3, max - min);
            const nearMin = buckets.filter(b => b.rho - min < range * 0.25);
            const nearMax = buckets.filter(b => max - b.rho < range * 0.25);
            nearMin.sort((a, b) => b.len - a.len);
            nearMax.sort((a, b) => b.len - a.len);
            return [nearMin[0], nearMax[0]];
        };
        const [top, bottom] = outerPair(hBuckets);
        const [left, right] = outerPair(vBuckets);
        if (!top || !bottom || !left || !right) return null;

        // 將 bucket 還原為一條代表性線段 (取 bucket 內所有點的兩端)
        const bucketToSegment = (b, isHoriz) => {
            const pts = [];
            for (const s of b.lines) {
                pts.push({ x: s.x1, y: s.y1 });
                pts.push({ x: s.x2, y: s.y2 });
            }
            if (isHoriz) {
                pts.sort((a, b) => a.x - b.x);
            } else {
                pts.sort((a, b) => a.y - b.y);
            }
            const p1 = pts[0];
            const p2 = pts[pts.length - 1];
            return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
        };

        return {
            top: bucketToSegment(top, true),
            bottom: bucketToSegment(bottom, true),
            left: bucketToSegment(left, false),
            right: bucketToSegment(right, false)
        };
    }

    function quadFromBorders(borders) {
        const tl = intersectLines(borders.top, borders.left);
        const tr = intersectLines(borders.top, borders.right);
        const br = intersectLines(borders.bottom, borders.right);
        const bl = intersectLines(borders.bottom, borders.left);
        if (!tl || !tr || !br || !bl) return null;
        return [tl, tr, br, bl];
    }

    // Canny + Hough：算出候選四邊形 (未套用)，回傳 { quad, score } 或 null
    function computeByCannyHough(canny) {
        if (!cvReady) return null;
        let stage = null, morphKernel = null, lines = null;
        try {
            stage = preprocessForDetection(canny);
            const { edged, w, h, ratio } = stage;
            morphKernel = cv.Mat.ones(3, 3, cv.CV_8U);
            cv.morphologyEx(edged, edged, cv.MORPH_CLOSE, morphKernel, new cv.Point(-1, -1), 1);

            lines = new cv.Mat();
            const minLen = Math.max(40, Math.min(w, h) * 0.18);
            cv.HoughLinesP(edged, lines, 1, Math.PI / 180, 55, minLen, 30);

            const segs = [];
            for (let i = 0; i < lines.rows; i++) {
                segs.push({
                    x1: lines.data32S[i * 4],
                    y1: lines.data32S[i * 4 + 1],
                    x2: lines.data32S[i * 4 + 2],
                    y2: lines.data32S[i * 4 + 3]
                });
            }
            if (segs.length < 4) return null;

            const borders = pickBorderLines(segs, w, h);
            if (!borders) return null;
            const quad = quadFromBorders(borders);
            if (!quad) return null;

            const imageQuad = mapQuadToImageSpace(quad, ratio);
            const score = scoreQuad(imageQuad, imageObj.width, imageObj.height);
            if (score <= 0) return null;
            return { quad: imageQuad, score };
        } catch (e) {
            console.warn('Canny+Hough 偵測失敗', e);
            return null;
        } finally {
            if (stage) disposeCvResources(stage.resized, stage.gray, stage.blur, stage.edged);
            disposeCvResources(morphKernel, lines);
        }
    }

    // 四邊形的每一條邊有多少比例真的壓在邊緣像素上 (3x3 鄰域)，回傳平均與最差的一邊
    function measureEdgeSupport(quad, data, w, h) {
        const sides = quad.map((p, i) => {
            const q = quad[(i + 1) % 4];
            const n = Math.max(1, Math.floor(Math.hypot(q.x - p.x, q.y - p.y) / 2));
            let hits = 0;
            for (let k = 0; k <= n; k++) {
                const x = Math.round(p.x + (q.x - p.x) * k / n);
                const y = Math.round(p.y + (q.y - p.y) * k / n);
                if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
                const o = y * w + x;
                if (data[o] || data[o - 1] || data[o + 1]
                    || data[o - w] || data[o - w - 1] || data[o - w + 1]
                    || data[o + w] || data[o + w - 1] || data[o + w + 1]) hits++;
            }
            return hits / (n + 1);
        });
        return { mean: (sides[0] + sides[1] + sides[2] + sides[3]) / 4, min: Math.min(...sides) };
    }

    // RANSAC：算出候選四邊形 (未套用)
    // 1. 逐條找出直線（只採計梯度方向與直線垂直的邊緣點，背景雜訊大多會被排除）
    // 2. 水平 / 垂直線兩兩組成四邊形，挑四邊最貼合邊緣的一組
    function computeByRansac(canny) {
        if (!cvReady) return null;
        let stage = null;
        try {
            stage = preprocessForDetection(canny);
            const { edged, blur, w, h, ratio } = stage;
            const data = edged.data;
            const gray = blur.data;

            // 先收集全部邊緣點再抽樣。Canny 的線只有 1px 寬，若用固定間距的網格取樣會整條漏掉
            const edgePts = [];
            for (let y = 1; y < h - 1; y++) {
                for (let x = 1; x < w - 1; x++) {
                    const o = y * w + x;
                    if (!data[o]) continue;
                    const gx = gray[o + 1] - gray[o - 1];
                    const gy = gray[o + w] - gray[o - w];
                    const mag = Math.hypot(gx, gy);
                    if (mag > 0) edgePts.push({ x, y, gx: gx / mag, gy: gy / mag });
                }
            }
            if (edgePts.length < 100) return null;
            const stride = Math.max(1, edgePts.length / 6000);
            let remaining = [];
            for (let i = 0; i < edgePts.length; i += stride) remaining.push(edgePts[Math.floor(i)]);

            const distThresh = Math.max(1.5, Math.min(w, h) * 0.003);
            const minInliers = Math.max(12, Math.min(w, h) * 0.1 / stride);
            const minGradDot = 0.92; // 梯度與法線夾角約 23° 以內
            const maxLinesPerGroup = 6;
            const horiz = [], vert = [];

            for (let round = 0; round < 24; round++) {
                const size = remaining.length;
                if (size < minInliers) break;
                if (horiz.length >= maxLinesPerGroup && vert.length >= maxLinesPerGroup) break;

                let bestCount = 0, best = null, tested = 0;
                for (let it = 0; it < 6000 && tested < 200; it++) {
                    const p1 = remaining[Math.floor(Math.random() * size)];
                    const p2 = remaining[Math.floor(Math.random() * size)];
                    const dx = p2.x - p1.x, dy = p2.y - p1.y;
                    const len = Math.hypot(dx, dy);
                    if (len < 20) continue;
                    const nx = -dy / len, ny = dx / len;
                    if (Math.abs(nx * p1.gx + ny * p1.gy) < minGradDot) continue;
                    if (Math.abs(nx * p2.gx + ny * p2.gy) < minGradDot) continue;
                    tested++;
                    const c = -(nx * p1.x + ny * p1.y);
                    let count = 0;
                    for (let m = 0; m < size; m++) {
                        const p = remaining[m];
                        if (Math.abs(nx * p.x + ny * p.y + c) < distThresh
                            && Math.abs(nx * p.gx + ny * p.gy) > minGradDot) count++;
                    }
                    if (count > bestCount) { bestCount = count; best = { nx, ny, c }; }
                }
                if (!best || bestCount < minInliers) break;

                // 用所有 inlier 做最小平方擬合，並從候選點移除，才能繼續找下一條
                const inliers = [], rest = [];
                for (const p of remaining) {
                    const near = Math.abs(best.nx * p.x + best.ny * p.y + best.c) < distThresh
                        && Math.abs(best.nx * p.gx + best.ny * p.gy) > minGradDot;
                    (near ? inliers : rest).push(p);
                }
                remaining = rest;

                let mx = 0, my = 0;
                for (const p of inliers) { mx += p.x; my += p.y; }
                mx /= inliers.length; my /= inliers.length;
                let sxx = 0, sxy = 0, syy = 0;
                for (const p of inliers) {
                    const dxp = p.x - mx, dyp = p.y - my;
                    sxx += dxp * dxp;
                    sxy += dxp * dyp;
                    syy += dyp * dyp;
                }
                const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
                const cosT = Math.cos(theta), sinT = Math.sin(theta);
                const line = {
                    x1: mx - cosT * 1000, y1: my - sinT * 1000,
                    x2: mx + cosT * 1000, y2: my + sinT * 1000
                };
                // pos：直線通過影像中線的位置，用來分上下 / 左右
                if (Math.abs(theta) < Math.PI / 4) {
                    line.pos = my + (w / 2 - mx) * sinT / cosT;
                    if (horiz.length < maxLinesPerGroup) horiz.push(line);
                } else {
                    line.pos = mx + (h / 2 - my) * cosT / sinT;
                    if (vert.length < maxLinesPerGroup) vert.push(line);
                }
            }
            if (horiz.length < 2 || vert.length < 2) return null;

            horiz.sort((a, b) => a.pos - b.pos);
            vert.sort((a, b) => a.pos - b.pos);
            let best = null;
            for (let t = 0; t < horiz.length - 1; t++) {
                for (let b = t + 1; b < horiz.length; b++) {
                    for (let l = 0; l < vert.length - 1; l++) {
                        for (let r = l + 1; r < vert.length; r++) {
                            const quad = quadFromBorders({
                                top: horiz[t], bottom: horiz[b], left: vert[l], right: vert[r]
                            });
                            if (!quad) continue;
                            const support = measureEdgeSupport(quad, data, w, h);
                            if (support.min < 0.6) continue; // 有一邊沒貼到邊緣就不可信
                            const imageQuad = mapQuadToImageSpace(quad, ratio);
                            const shape = scoreQuad(imageQuad, imageObj.width, imageObj.height);
                            if (shape <= 0) continue;
                            const rank = shape * support.mean * support.mean;
                            if (!best || rank > best.rank) {
                                best = { quad: imageQuad, score: shape * support.mean, rank };
                            }
                        }
                    }
                }
            }
            return best && { quad: best.quad, score: best.score };
        } catch (e) {
            console.warn('RANSAC 偵測失敗', e);
            return null;
        } finally {
            if (stage) disposeCvResources(stage.resized, stage.gray, stage.blur, stage.edged);
        }
    }

    // Canny + 輪廓多邊形近似：把 autoDetectCornersLocal 內部改為回傳候選（不套用）
    function computeByContour(canny) {
        if (!cvReady) return null;
        let stage = null, morphKernel = null, contours = null, hierarchy = null;
        const sortableContours = [];
        try {
            stage = preprocessForDetection(canny);
            const { edged, w, h, ratio } = stage;
            morphKernel = cv.Mat.ones(5, 5, cv.CV_8U);
            cv.morphologyEx(edged, edged, cv.MORPH_CLOSE, morphKernel, new cv.Point(-1, -1), 2);

            contours = new cv.MatVector();
            hierarchy = new cv.Mat();
            cv.findContours(edged, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
            const minArea = w * h * 0.02;

            for (let i = 0; i < contours.size(); ++i) {
                const cnt = contours.get(i);
                const area = cv.contourArea(cnt);
                if (area > minArea) sortableContours.push({ cnt, area });
                else cnt.delete();
            }
            sortableContours.sort((a, b) => b.area - a.area);

            let bestScore = 0;
            let bestQuad = null;
            for (let i = 0; i < Math.min(5, sortableContours.length); ++i) {
                const cnt = sortableContours[i].cnt;
                const peri = cv.arcLength(cnt, true);
                for (const eps of [0.01, 0.02, 0.03, 0.04, 0.05]) {
                    const approx = new cv.Mat();
                    try {
                        cv.approxPolyDP(cnt, approx, eps * peri, true);
                        if (approx.rows === 4) {
                            const smallQuad = [];
                            for (let k = 0; k < 4; k++) {
                                smallQuad.push({ x: approx.data32S[k * 2], y: approx.data32S[k * 2 + 1] });
                            }
                            const imageQuad = mapQuadToImageSpace(smallQuad, ratio);
                            const score = scoreQuad(imageQuad, imageObj.width, imageObj.height);
                            if (score > bestScore) {
                                bestScore = score;
                                bestQuad = imageQuad;
                            }
                        }
                    } finally {
                        approx.delete();
                    }
                }
            }
            if (!bestQuad || bestScore <= 0) return null;
            return { quad: bestQuad, score: bestScore };
        } catch (e) {
            console.warn('輪廓偵測失敗', e);
            return null;
        } finally {
            sortableContours.forEach(item => disposeCvResources(item.cnt));
            if (stage) disposeCvResources(stage.resized, stage.gray, stage.blur, stage.edged);
            disposeCvResources(morphKernel, contours, hierarchy);
        }
    }

    // 比較四條邊的內外側亮度：1 = 四邊內側都較亮（紙張）、-1 = 都較暗（深色證件、文字區塊）、
    // 0 = 不一致或沒有差別（表格框線、木紋、反光）
    function getInnerContrast(quad) {
        let stage = null;
        try {
            stage = preprocessForDetection();
            const { blur, w, h, ratio } = stage;
            const gray = blur.data;
            const pts = quad.map(p => ({ x: p.x / ratio, y: p.y / ratio }));
            const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
            const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;
            const near = Math.max(3, Math.min(w, h) * 0.006);
            const offsets = [near, near * 1.5, near * 2];
            const at = (x, y) => gray[clampNumber(Math.round(y), 0, h - 1) * w + clampNumber(Math.round(x), 0, w - 1)];
            const samples = 40;

            const sides = pts.map((p, i) => {
                const q = pts[(i + 1) % 4];
                const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
                let nx = -(q.y - p.y) / len, ny = (q.x - p.x) / len;
                if (nx * (cx - p.x) + ny * (cy - p.y) < 0) { nx = -nx; ny = -ny; } // 法線朝內
                let brighter = 0, total = 0;
                for (let k = 0; k < samples; k++) {
                    const t = 0.08 + 0.84 * k / (samples - 1); // 避開角落（證件有圓角）
                    const x = p.x + (q.x - p.x) * t, y = p.y + (q.y - p.y) * t;
                    const diff = offsets.reduce((sum, d) =>
                        sum + at(x + nx * d, y + ny * d) - at(x - nx * d, y - ny * d), 0) / offsets.length;
                    total += diff;
                    if (diff > 0) brighter++;
                }
                return { mean: total / samples, brighter: brighter / samples };
            });
            if (sides.every(side => side.mean >= 2 && side.brighter >= 0.8)) return 1;
            if (sides.every(side => side.mean <= -2 && side.brighter <= 0.2)) return -1;
            return 0;
        } finally {
            if (stage) disposeCvResources(stage.resized, stage.gray, stage.blur, stage.edged);
        }
    }

    const DETECTION_RUNNERS = {
        'canny-hough': computeByCannyHough,
        'canny-contour': computeByContour,
        ransac: computeByRansac
    };
    // 淺色桌面拍白紙時，依亮度算出的門檻會高到什麼都抓不到，這時才依序放寬重試
    const RELAXED_CANNY = [{ lower: 20, upper: 60 }, { lower: 10, upper: 30 }];

    // outer 是否把 inner 整個包住，而且明顯比較大
    function enclosesQuad(outer, inner) {
        if (getPolygonArea(outer) < getPolygonArea(inner) * 1.1) return false;
        const cx = (outer[0].x + outer[2].x) / 2, cy = (outer[0].y + outer[2].y) / 2;
        return outer.every((p, i) => {
            const q = outer[(i + 1) % 4];
            const side = pt => (q.x - p.x) * (pt.y - p.y) - (q.y - p.y) * (pt.x - p.x);
            const inside = Math.sign(side({ x: cx, y: cy }));
            return inner.every(pt => side(pt) * inside > 0);
        });
    }

    // 依序執行指定的演算法，套用分數最高的結果
    async function detectWith(names) {
        if (!cvReady) return false;
        const source = imageObj.src;
        const pointsBefore = JSON.stringify(points);
        // 偵測途中換了照片，或使用者已經自己動手調整，就不要再蓋掉
        const isOutdated = () => imageObj.src !== source || JSON.stringify(points) !== pointsBefore;

        // 內側不比外側亮的結果，可能只是紙上的表格或文字區塊。先留著，
        // 放寬門檻找包住它的紙邊，找不到才用它
        let held = null;
        for (const canny of [null, ...RELAXED_CANNY]) {
            const results = [];
            for (const name of names) {
                const res = DETECTION_RUNNERS[name](canny);
                if (res) {
                    const contrast = getInnerContrast(res.quad);
                    const reliable = !canny || contrast !== 0; // 放寬門檻後雜訊變多，要求比較嚴
                    if (reliable && (!held || enclosesQuad(res.quad, held.quad))) results.push({ ...res, name, contrast });
                }
                // 每個之間讓步一次，避免佔滿主緒
                await new Promise(resolve => setTimeout(resolve, 0));
                if (isOutdated()) return false;
            }
            if (!results.length) continue;
            results.sort((a, b) => b.score - a.score);
            held = results[0];
            if (held.contrast === 1) break;
        }
        if (!held) return false;
        console.log(`✅ 偵測選用 ${held.name}（分數 ${held.score.toFixed(2)}）`);
        return applyDetectionResult(held.quad);
    }

    // 自動：三個演算法都跑一次，挑分數最高的結果
    function detectByAuto() {
        return detectWith(Object.keys(DETECTION_RUNNERS));
    }

    // 根據下拉選單挑選的演算法執行偵測
    async function runDetectionByAlgo(algo) {
        if (!algo) algo = getCurrentDetectionAlgo();
        return DETECTION_RUNNERS[algo] ? detectWith([algo]) : detectByAuto();
    }

    // 軟體濾鏡的整張預覽：先縮小再運算並快取，拖曳角點時不必每一幀重算
    const PREVIEW_MAX_DIM = 1200;
    const magnifierCanvas = document.createElement('canvas');
    const softwarePreview = { canvas: document.createElement('canvas'), key: null };
    function getSoftwarePreview(params) {
        const key = JSON.stringify(params);
        if (softwarePreview.key !== key) {
            const { width, height } = imageObj;
            const scale = Math.min(1, PREVIEW_MAX_DIM / Math.max(width, height));
            renderFiltered(softwarePreview.canvas, imageObj, { sx: 0, sy: 0, sw: width, sh: height },
                width * scale, height * scale, params);
            softwarePreview.key = key;
        }
        return softwarePreview.canvas;
    }

    // 繪製 Canvas
    function drawCanvas() {
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        const activeIdx = draggingIdx !== -1 ? draggingIdx : selectedIdx;
        const activeEdgeIdx = draggingEdgeIdx !== -1 ? draggingEdgeIdx : selectedEdgeIdx;

        // 取得濾鏡數值並轉換為 CSS Filter 語法以達到即時預覽效果
        const b = document.getElementById('slider_b').value;
        const c = document.getElementById('slider_c').value;
        let s = document.getElementById('slider_s').value;

        const isGrayscale = document.getElementById('chkGrayscale').checked;
        const isBinarize = document.getElementById('chkBinarize').checked;
        const denoise = document.getElementById('slider_denoise').value;

        if (isGrayscale || isBinarize) s = 0; // 若選擇黑白/二值化，強制將預覽飽和度歸零
        let extraFilter = isBinarize ? ' contrast(500%)' : ''; // 透過極高對比度來模擬二值化的視覺預覽效果
        if (denoise > 0) extraFilter += ` blur(${denoise / 100}px)`; // 透過動態輕微模糊來模擬降噪的視覺預覽效果

        const cssFilter = `brightness(${b}%) contrast(${c}%) saturate(${s}%)${extraFilter}`;
        const filterParams = { brightness: b / 100, contrast: c / 100, saturate: s / 100, binarize: isBinarize };
        // 不支援 ctx.filter 的瀏覽器 (Safari) 改用像素運算；降噪的預覽差異極小，備援時略過
        const useSoftwareFilter = !supportsCanvasFilter && !isNeutralFilter(filterParams);
        if (useSoftwareFilter) {
            ctx.drawImage(getSoftwarePreview(filterParams), 0, 0, canvas.width, canvas.height);
        } else {
            ctx.filter = cssFilter;
            ctx.drawImage(imageObj, 0, 0);
            ctx.filter = 'none'; // 繪製完圖片後關閉濾鏡，以免影響紅點與綠線的顏色
        }

        // --- 繪製九宮格輔助線 ---
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.6)'; // 半透明白色
        ctx.lineWidth = Math.max(1, (canvas.width * 0.002) / transform.scale); // 線寬隨縮放自動調細
        ctx.setLineDash([5, 5]); // 設定為虛線效果，避免太搶眼
        ctx.beginPath();
        for (let i = 1; i <= 2; i++) {
            // 垂直線 (1/3 與 2/3 處)
            ctx.moveTo(canvas.width * (i / 3), 0);
            ctx.lineTo(canvas.width * (i / 3), canvas.height);
            // 水平線 (1/3 與 2/3 處)
            ctx.moveTo(0, canvas.height * (i / 3));
            ctx.lineTo(canvas.width, canvas.height * (i / 3));
        }
        ctx.stroke();
        ctx.restore();

        if (points.length !== 4) return;

        // 畫線
        ctx.strokeStyle = '#00FF00';
        ctx.lineWidth = (canvas.width * 0.005) / transform.scale;
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(points[i].x, points[i].y);
        ctx.closePath();
        ctx.stroke();

        // 畫選取邊緣的高亮線條
        if (activeEdgeIdx !== -1) {
            ctx.strokeStyle = 'rgba(255, 255, 0, 0.9)';
            ctx.lineWidth = (canvas.width * 0.008) / transform.scale;
            ctx.beginPath();
            ctx.moveTo(points[activeEdgeIdx].x, points[activeEdgeIdx].y);
            ctx.lineTo(points[(activeEdgeIdx + 1) % 4].x, points[(activeEdgeIdx + 1) % 4].y);
            ctx.stroke();
        }

        // 畫邊緣中點 (藍色控制方塊)
        const midRadius = (canvas.width * 0.015) / transform.scale;
        for (let i = 0; i < 4; i++) {
            const midX = (points[i].x + points[(i + 1) % 4].x) / 2;
            const midY = (points[i].y + points[(i + 1) % 4].y) / 2;
            ctx.beginPath();
            ctx.rect(midX - midRadius, midY - midRadius, midRadius * 2, midRadius * 2);
            if (i === activeEdgeIdx) {
                ctx.fillStyle = 'rgba(255, 255, 0, 0.9)';
                ctx.fill();
                ctx.lineWidth = (canvas.width * 0.005) / transform.scale;
                ctx.strokeStyle = '#FF0000';
                ctx.stroke();
            } else {
                ctx.fillStyle = 'rgba(0, 123, 255, 0.8)'; // 藍色代表邊緣
                ctx.fill();
            }
        }

        // 畫點
        const radius = (canvas.width * 0.02) / transform.scale;
        points.forEach((p, i) => {
            ctx.beginPath();
            ctx.arc(p.x, p.y, (i === activeIdx) ? radius * 1.5 : radius, 0, 2 * Math.PI);
            if (i === activeIdx && activeIdx === selectedIdx && draggingIdx === -1) {
                ctx.fillStyle = 'rgba(255, 255, 0, 0.9)'; // 選取狀態：黃色
                ctx.fill();
                ctx.lineWidth = (canvas.width * 0.005) / transform.scale;
                ctx.strokeStyle = '#FF0000';
                ctx.stroke();
            } else {
                ctx.fillStyle = 'rgba(255, 0, 0, 0.8)'; // 一般狀態：紅色
                ctx.fill();
            }
        });

        // --- 兩段式操作提示：告訴使用者「再拖一次可移動」 ---
        if (draggingIdx === -1 && draggingEdgeIdx === -1) {
            let hintPos = null;
            if (armedDragIdx !== -1 && points[armedDragIdx]) {
                hintPos = points[armedDragIdx];
            } else if (armedDragEdgeIdx !== -1) {
                const a = points[armedDragEdgeIdx];
                const b = points[(armedDragEdgeIdx + 1) % 4];
                if (a && b) hintPos = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
            }
            if (hintPos) {
                const text = '再拖一次可移動';
                const fontPx = Math.max(14, (canvas.width * 0.028) / transform.scale);
                const padX = fontPx * 0.6;
                const padY = fontPx * 0.35;
                ctx.save();
                ctx.font = `bold ${fontPx}px sans-serif`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                const boxW = ctx.measureText(text).width + padX * 2;
                const boxH = fontPx + padY * 2;
                const offset = fontPx * 1.6; // 提示框與點的距離
                let bx = hintPos.x - boxW / 2;
                let by = hintPos.y - boxH - offset;
                if (by < 0) by = hintPos.y + offset; // 靠近上緣時改放下方
                bx = Math.max(0, Math.min(canvas.width - boxW, bx));

                ctx.fillStyle = 'rgba(0, 0, 0, 0.78)';
                ctx.strokeStyle = 'rgba(255, 235, 60, 0.95)';
                ctx.lineWidth = Math.max(1, (canvas.width * 0.002) / transform.scale);
                ctx.beginPath();
                if (typeof ctx.roundRect === 'function') {
                    ctx.roundRect(bx, by, boxW, boxH, padY);
                } else {
                    ctx.rect(bx, by, boxW, boxH);
                }
                ctx.fill();
                ctx.stroke();
                ctx.fillStyle = '#FFEB3C';
                ctx.fillText(text, bx + boxW / 2, by + boxH / 2);
                ctx.restore();
            }
        }

        // --- 放大鏡 (Magnifier) 功能 ---
        let magCenter = null;
        if (activeIdx !== -1) {
            magCenter = points[activeIdx];
        } else if (activeEdgeIdx !== -1) {
            magCenter = { x: (points[activeEdgeIdx].x + points[(activeEdgeIdx + 1) % 4].x) / 2, y: (points[activeEdgeIdx].y + points[(activeEdgeIdx + 1) % 4].y) / 2 };
        }

        if (magCenter) {
            const pt = magCenter;
            const zoomFactor = 3; // 放大倍率
            const magDispSize = (canvas.width * 0.3) / transform.scale; // 放大鏡實體大小保持不變
            const margin = (canvas.width * 0.02) / transform.scale;

            // 決定放大鏡擺放位置：若手指在畫面左側，放大鏡放右邊；反之放左側避免遮擋
            const magX = (pt.x < canvas.width / 2) ? canvas.width - magDispSize - margin : margin;
            const magY = margin;

            const magCx = magX + magDispSize / 2;
            const magCy = magY + magDispSize / 2;
            const magRadius = magDispSize / 2;

            ctx.save();

            // 畫放大鏡的圓形路徑並設定剪裁 (clip)
            ctx.beginPath();
            ctx.arc(magCx, magCy, magRadius, 0, 2 * Math.PI);
            ctx.fillStyle = '#000000';
            ctx.fill();

            // 限制接下來的繪圖只出現在圓形內
            ctx.clip();

            // 將座標系原點移到放大鏡「中心」，並放大
            ctx.save();
            ctx.translate(magCx, magCy);
            ctx.scale(zoomFactor, zoomFactor);

            // 放大鏡內的圖片也套用相同的即時濾鏡
            if (useSoftwareFilter) {
                // 只處理放大鏡看得到的範圍，維持原始解析度方便對準
                const size = Math.ceil(magDispSize / zoomFactor);
                const region = { sx: pt.x - size / 2, sy: pt.y - size / 2, sw: size, sh: size };
                ctx.drawImage(
                    renderFiltered(magnifierCanvas, imageObj, region, size, size, filterParams),
                    -size / 2, -size / 2, size, size
                );
            } else {
                ctx.filter = cssFilter;
                ctx.drawImage(imageObj, -pt.x, -pt.y);
                ctx.filter = 'none';
            }

            ctx.restore(); // 恢復比例與原點，但保留圓形 clip 狀態

            // 在放大鏡上方疊加畫上綠色「十字對準線」
            ctx.strokeStyle = '#00FF00';
            ctx.lineWidth = (canvas.width * 0.003) / transform.scale;
            ctx.beginPath();
            ctx.moveTo(magCx, magCy - magRadius);
            ctx.lineTo(magCx, magCy + magRadius);
            ctx.moveTo(magCx - magRadius, magCy);
            ctx.lineTo(magCx + magRadius, magCy);
            ctx.stroke();

            // 在放大鏡內部下方顯示即時像素座標 (超出圓形範圍的黑底會被自動隱藏)
            const textBarHeight = magDispSize * 0.18; // 資訊條高度
            ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';     // 半透明黑底
            ctx.fillRect(magX, magY + magDispSize - textBarHeight, magDispSize, textBarHeight);
            ctx.fillStyle = '#00FF00';                // 綠色螢光字
            ctx.font = `bold ${textBarHeight * 0.7}px monospace`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(`X:${Math.round(pt.x)} Y:${Math.round(pt.y)}`, magCx, magCy + magRadius - textBarHeight / 2);
            ctx.restore();

            // 畫上白色的圓形外框 (在 clip 取消後畫，確保外框完整且清晰)
            ctx.save();
            ctx.beginPath();
            ctx.arc(magCx, magCy, magRadius, 0, 2 * Math.PI);
            ctx.lineWidth = (canvas.width * 0.005) / transform.scale;
            ctx.strokeStyle = '#FFFFFF';
            ctx.stroke();
            ctx.restore();
        }
    }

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

        const offCanvas = document.getElementById('offscreenCanvas');
        offCanvas.width = cropR * 2;
        offCanvas.height = cropR * 2;
        const offCtx = offCanvas.getContext('2d');
        offCtx.drawImage(imageObj, pt.x - cropR, pt.y - cropR, cropR * 2, cropR * 2, 0, 0, cropR * 2, cropR * 2);

        let src = null, gray = null, blur = null, edged = null, lines = null;
        try {
            src = cv.imread('offscreenCanvas');
            gray = new cv.Mat();
            cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY, 0);
            blur = new cv.Mat();
            cv.GaussianBlur(gray, blur, new cv.Size(3, 3), 0);

            const { lower, upper } = computeAdaptiveCannyThresholds(blur);
            edged = new cv.Mat();
            cv.Canny(blur, edged, lower, upper);

            lines = new cv.Mat();
            const minLen = Math.max(8, cropR * 0.3);
            cv.HoughLinesP(edged, lines, 1, Math.PI / 180, 25, minLen, 10);
            if (lines.rows < 2) return false;

            // 收集所有線段
            const segs = [];
            for (let i = 0; i < lines.rows; i++) {
                const x1 = lines.data32S[i * 4];
                const y1 = lines.data32S[i * 4 + 1];
                const x2 = lines.data32S[i * 4 + 2];
                const y2 = lines.data32S[i * 4 + 3];
                let theta = Math.atan2(y2 - y1, x2 - x1);
                while (theta < -Math.PI / 2) theta += Math.PI;
                while (theta > Math.PI / 2) theta -= Math.PI;
                segs.push({ x1, y1, x2, y2, theta, len: Math.hypot(x2 - x1, y2 - y1) });
            }
            // 分成水平群與垂直群，取各群中最長線段
            const hs = segs.filter(s => Math.abs(s.theta) < Math.PI / 4).sort((a, b) => b.len - a.len);
            const vs = segs.filter(s => Math.abs(s.theta) >= Math.PI / 4).sort((a, b) => b.len - a.len);
            if (!hs.length || !vs.length) return false;

            const inter = intersectLines(hs[0], vs[0]);
            if (!inter) return false;
            // 限制交點必須在 crop 範圍內，避免亂跳
            if (inter.x < 0 || inter.y < 0 || inter.x >= cropR * 2 || inter.y >= cropR * 2) return false;

            // cornerSubPix 次像素精修
            let cornersMat = null;
            try {
                cornersMat = cv.matFromArray(1, 1, cv.CV_32FC2, [inter.x, inter.y]);
                const winSize = new cv.Size(5, 5);
                const zeroZone = new cv.Size(-1, -1);
                const criteria = new cv.TermCriteria(cv.TermCriteria_EPS | cv.TermCriteria_MAX_ITER, 20, 0.03);
                cv.cornerSubPix(gray, cornersMat, winSize, zeroZone, criteria);
                inter.x = cornersMat.data32F[0];
                inter.y = cornersMat.data32F[1];
            } catch (_) {
                // 若不支援就沿用原本交點
            } finally {
                disposeCvResources(cornersMat);
            }

            const cx = cropR, cy = cropR;
            const maxJump = cropR * 0.8; // 太遠就不信任
            const dx = inter.x - cx;
            const dy = inter.y - cy;
            const jumpDist = Math.hypot(dx, dy);
            if (jumpDist > maxJump) return false;
            points[idx].x = clampNumber(pt.x + dx, 0, imageObj.width);
            points[idx].y = clampNumber(pt.y + dy, 0, imageObj.height);
            drawCanvas();
            return jumpDist > cropR * 0.25;
        } catch (e) {
            console.warn("自動吸附失敗", e);
            return false;
        } finally {
            disposeCvResources(src, gray, blur, edged, lines);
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

    canvas.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        updateCanvasActiveState();

        if (activePointers.size === 2) {
            // --- 雙指模式：開始縮放 (Pinch to Zoom) ---
            draggingIdx = -1;
            draggingEdgeIdx = -1;
            armedDragIdx = -1;
            armedDragEdgeIdx = -1;
            isDragging = false;
            lastPanPoint = null;
            const pts = Array.from(activePointers.values());
            initialPinchDistance = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
            initialPinchCenter = { x: (pts[0].x + pts[1].x)/2, y: (pts[0].y + pts[1].y)/2 };
            initialTransform = { ...transform };
            // 畫布未位移時的左上角：transform 是相對於它計算，手勢座標則是相對於視窗
            const rect = canvas.getBoundingClientRect();
            initialCanvasOrigin = { x: rect.left - transform.x, y: rect.top - transform.y };
            drawCanvas(); // 取消選取狀態
            return;
        }

        if (activePointers.size === 1) {
            // --- 單指模式：點擊角點、邊緣或準備平移 ---
            const pos = getPointerPos(e);
            // 調整觸控判定半徑，確保放大後觸控範圍不會縮水
            const hitRadius = (canvas.width * 0.08) / transform.scale;

            const cornerHit = points.findIndex(p => Math.hypot(p.x - pos.x, p.y - pos.y) < hitRadius);
            if (cornerHit !== -1) {
                // 點擊到「角點」— 兩段式：第一次僅選取，再點同一個才拖曳
                selectedIdx = cornerHit;
                selectedEdgeIdx = -1;
                if (armedDragIdx === cornerHit) {
                    draggingIdx = cornerHit; // 第二次點：允許拖曳
                } else {
                    draggingIdx = -1;         // 第一次點：只選取，不移動
                    armedDragIdx = cornerHit;
                    armedDragEdgeIdx = -1;
                }
                isDragging = false;
                lastPanPoint = null;
            } else {
                // 檢查是否點擊到「邊緣中點」
                const midpoints = points.map((p, i) => ({ x: (p.x + points[(i + 1) % 4].x) / 2, y: (p.y + points[(i + 1) % 4].y) / 2 }));
                const edgeHit = midpoints.findIndex(p => Math.hypot(p.x - pos.x, p.y - pos.y) < hitRadius);

                if (edgeHit !== -1) {
                    selectedEdgeIdx = edgeHit;
                    selectedIdx = -1;
                    if (armedDragEdgeIdx === edgeHit) {
                        draggingEdgeIdx = edgeHit; // 第二次點：允許拖曳
                        lastEdgeDragPoint = { x: pos.x, y: pos.y };
                    } else {
                        draggingEdgeIdx = -1;      // 第一次點：只選取
                        armedDragEdgeIdx = edgeHit;
                        armedDragIdx = -1;
                        lastEdgeDragPoint = null;
                    }
                    isDragging = false;
                    lastPanPoint = null;
                } else {
                    selectedIdx = -1;
                    selectedEdgeIdx = -1;
                    armedDragIdx = -1;
                    armedDragEdgeIdx = -1;
                    lastPanPoint = { x: e.clientX, y: e.clientY }; // 準備單指平移
                }
            }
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
            const currentCenter = { x: (pts[0].x + pts[1].x)/2, y: (pts[0].y + pts[1].y)/2 };

            const scaleDiff = currentDistance / initialPinchDistance;
            let newScale = initialTransform.scale * scaleDiff;
            newScale = Math.max(0.5, Math.min(newScale, 10)); // 限制縮放比例 0.5x ~ 10x

            const scaleRatio = newScale / initialTransform.scale;
            const { x: ox, y: oy } = initialCanvasOrigin;
            const newX = currentCenter.x - ox - (initialPinchCenter.x - ox - initialTransform.x) * scaleRatio;
            const newY = currentCenter.y - oy - (initialPinchCenter.y - oy - initialTransform.y) * scaleRatio;

            transform = { scale: newScale, x: newX, y: newY };
            updateCanvasTransform();
            return;
        }

        if (activePointers.size === 1) {
            // --- 單指模式：拖曳角點、邊緣或平移畫布 ---
            if (draggingIdx !== -1) {
                const pos = getPointerPos(e);
                points[draggingIdx] = {
                    x: clampNumber(pos.x, 0, imageObj.width),
                    y: clampNumber(pos.y, 0, imageObj.height)
                };
                isDragging = true;
                drawCanvas();
            } else if (draggingEdgeIdx !== -1) {
                const pos = getPointerPos(e);
                const moved = movePointsBy(
                    [draggingEdgeIdx, (draggingEdgeIdx + 1) % 4],
                    pos.x - lastEdgeDragPoint.x,
                    pos.y - lastEdgeDragPoint.y
                );
                // 只前進實際移動的量：碰到圖片邊界後往回拖，邊才會跟手指對齊
                lastEdgeDragPoint = { x: lastEdgeDragPoint.x + moved.dx, y: lastEdgeDragPoint.y + moved.dy };
                isDragging = true;
                drawCanvas();
            } else if (lastPanPoint) {
                const dx = e.clientX - lastPanPoint.x;
                const dy = e.clientY - lastPanPoint.y;
                transform.x += dx;
                transform.y += dy;
                lastPanPoint = { x: e.clientX, y: e.clientY };
                updateCanvasTransform();
            }
        }
    });

    // 處理放開/取消事件 (Touch End / Mouse Up)
    const pointerUpHandler = (e) => {
        e.preventDefault();
        activePointers.delete(e.pointerId);
        updateCanvasActiveState();

        if (activePointers.size < 2) {
            initialPinchDistance = null;
        }

        if (activePointers.size === 0) {
            if (isDragging) { // 檢查是否有發生拖曳
                allowDeferredAutoDetect = false;
                pendingOpenCvAutoDetect = false;
                const beforeSnap = JSON.parse(JSON.stringify(points));
                // 拖曳角點就吸附該點；拖曳邊則吸附其相連的兩個角點
                const snapTargets = draggingIdx !== -1
                    ? [draggingIdx]
                    : [draggingEdgeIdx, (draggingEdgeIdx + 1) % 4];
                const pulledFar = snapTargets.map(snapPoint).some(Boolean);
                pointsDirty = true;
                hideAlgoChip();
                savePointsState(); // 每次拖曳完成後，儲存狀態供復原
                if (pulledFar) showSnapToast(beforeSnap);
            }
            draggingIdx = -1;
            draggingEdgeIdx = -1;
            lastEdgeDragPoint = null;
            isDragging = false;
            lastPanPoint = null;
            drawCanvas(); // 完成所有操作後最終重繪
        } else if (activePointers.size === 1) {
            // 從兩指變回單指時，將剩餘的手指設為平移起點，防止畫面跳動
            const remaining = Array.from(activePointers.values())[0];
            lastPanPoint = { x: remaining.x, y: remaining.y };
            draggingIdx = -1;
            draggingEdgeIdx = -1; // 修正：當從兩指縮放變回單指平移時，應一併重置邊緣拖曳狀態
        }
    };

    canvas.addEventListener('pointerup', pointerUpHandler);
    canvas.addEventListener('pointercancel', pointerUpHandler);
    canvas.addEventListener('pointerout', pointerUpHandler);

    // 方向鍵微調邏輯；回傳角點是否真的有移動（歷史紀錄由呼叫端在放開按鍵時儲存）
    const nudgePoint = (dx, dy) => {
        const step = parseInt(document.getElementById('nudgeStep').value, 10);
        const targets = selectedIdx !== -1 ? [selectedIdx]
            : selectedEdgeIdx !== -1 ? [selectedEdgeIdx, (selectedEdgeIdx + 1) % 4]
            : [];
        if (!targets.length) return false;

        allowDeferredAutoDetect = false;
        pendingOpenCvAutoDetect = false;
        const moved = movePointsBy(targets, dx * step, dy * step);
        if (!moved.dx && !moved.dy) return false;
        drawCanvas();
        pointsDirty = true;
        hideAlgoChip();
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
            outputRes: parseInt(document.getElementById('outputResolution').value, 10),
            filters: {
                whiteBalance: !!document.getElementById('chkWhiteBalance')?.checked,
                shadow: !!document.getElementById('chkShadow')?.checked,
                denoise: parseFloat(document.getElementById('slider_denoise').value) / 100.0,
                brightness: parseFloat(document.getElementById('slider_b').value) / 100.0,
                contrast: parseFloat(document.getElementById('slider_c').value) / 100.0,
                saturate: parseFloat(document.getElementById('slider_s').value) / 100.0,
                sharp: parseFloat(document.getElementById('slider_sharp').value) / 100.0,
                grayscale: !!document.getElementById('chkGrayscale').checked,
                binarize: !!document.getElementById('chkBinarize').checked
            }
        };
    }

    // Blob → data URL：確保下游的 downloadJpg / share / addToPdf / downloadPdf
    // 那幾個 handler 讀到 resultImage.src 時仍是 data:image/... 開頭
    function blobToDataURL(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error || new Error('FileReader 失敗'));
            reader.readAsDataURL(blob);
        });
    }

    function showResultCard(imageSrc, finalW, finalH, blobSize) {
        document.getElementById('resultImage').src = imageSrc;
        document.getElementById('resultResolution').textContent = `📐 圖片尺寸：${finalW} x ${finalH} 像素`;
        if (typeof blobSize === 'number') {
            document.getElementById('resultSize').textContent = `| 💾 檔案大小：${formatBytes(blobSize)}`;
        } else {
            document.getElementById('resultSize').textContent = '';
        }
        document.getElementById('editorCard').style.display = 'none';
        floatingControls.classList.remove('visible');
        document.body.classList.remove('controls-visible');
        document.getElementById('resultCard').style.display = 'block';
        resultSaved = false;
        updateQualityCheckNotice();
        updatePdfCartVisibility();
        window.scrollTo({ top: 0, behavior: 'smooth' });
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
    }
    function cancelProcessing() {
        processJobId++;
        endProcessing();
    }

    processBtn.addEventListener('click', async () => {
        if (!cvReady) {
            setEngineStatus('影像引擎仍在背景載入，請稍候幾秒再裁切。');
            updateProcessButtonState();
            return;
        }
        const jobId = ++processJobId;
        const isCancelled = () => jobId !== processJobId;
        loading.style.display = 'block'; processBtn.disabled = true;

        // 稍微延遲以確保瀏覽器有空檔渲染 Loading UI
        await new Promise(resolve => setTimeout(resolve, 50));
        if (isCancelled()) return;

        const params = collectProcessParams();

        // -------- 優先走 Web Worker --------
        try {
            // 主緒引擎已就緒；worker 若遲遲沒好就先用主緒處理，不讓使用者乾等
            const workerReady = await Promise.race([
                initOpencvWorker(),
                new Promise(resolve => setTimeout(() => resolve(false), WORKER_READY_WAIT_MS))
            ]);
            if (isCancelled()) return;
            if (workerReady && workerAvailable) {
                const bitmap = await createImageBitmap(imageObj);
                const workerRes = await postWorker('process', {
                    imageBitmap: bitmap,
                    points: params.points,
                    aspectRatio: params.aspectRatio,
                    outputRes: params.outputRes,
                    filters: params.filters
                }, [bitmap]);
                // 轉成 data URL 讓 download / share / addToPdf / downloadPdf 那幾個 handler 通用
                const dataUrl = await blobToDataURL(workerRes.blob);
                if (isCancelled()) return;
                showResultCard(dataUrl, workerRes.width, workerRes.height, workerRes.blob.size);
                endProcessing();
                return; // 完成
            }
        } catch (err) {
            if (isCancelled()) return;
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

            // --- 根據使用者選擇限制最大輸出像素 ---
            let outRes = parseInt(document.getElementById('outputResolution').value, 10);
            let currentMaxDim = Math.max(finalW, finalH);
            if (outRes > 0 && currentMaxDim > outRes) {
                let scale = outRes / currentMaxDim;
                finalW = Math.round(finalW * scale);
                finalH = Math.round(finalH * scale);
            }

            // --------------------------------------------------
            // 步驟 2：執行透視變換 (Perspective Transform)
            // --------------------------------------------------
            dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, finalW - 1, 0, finalW - 1, finalH - 1, 0, finalH - 1]);
            perspectiveTransform = cv.getPerspectiveTransform(srcTri, dstTri);

            warped = new cv.Mat();
            // 文字/證件類影像用 INTER_CUBIC 內插，比 INTER_LINEAR 銳利
            cv.warpPerspective(src, warped, perspectiveTransform, new cv.Size(finalW, finalH), cv.INTER_CUBIC, cv.BORDER_CONSTANT, new cv.Scalar());

            // 讓 UI 有機會呼吸，避免整條管線把主緒卡住
            const yieldToUI = () => new Promise(r => setTimeout(r, 0));

            await yieldToUI();
            if (isCancelled()) return;

            // --------------------------------------------------
            // 步驟 3a：自動白平衡 (Gray-world) — 讓紙張回到中性白
            // --------------------------------------------------
            const isWhiteBalance = document.getElementById('chkWhiteBalance')?.checked;
            if (isWhiteBalance) {
                try {
                    cv.cvtColor(warped, warped, cv.COLOR_RGBA2RGB, 0);
                    const wbChannels = new cv.MatVector();
                    cv.split(warped, wbChannels);
                    // MatVector.get() 每次都回傳新的 Mat，用完要自己 delete，否則整塊影像會漏掉
                    const singles = [0, 1, 2].map(ch => wbChannels.get(ch));
                    const means = singles.map(single => cv.mean(single)[0]);
                    const target = (means[0] + means[1] + means[2]) / 3;
                    singles.forEach((single, ch) => {
                        single.convertTo(single, -1, target / Math.max(1, means[ch]), 0);
                        wbChannels.set(ch, single);
                        single.delete();
                    });
                    cv.merge(wbChannels, warped);
                    wbChannels.delete();
                    cv.cvtColor(warped, warped, cv.COLOR_RGB2RGBA, 0);
                } catch (err) {
                    console.warn('白平衡失敗', err);
                }
            }

            await yieldToUI();

            // --------------------------------------------------
            // 步驟 3b：陰影 / 光場校正 — 估計背景光後除掉
            // --------------------------------------------------
            const isShadowRemoval = document.getElementById('chkShadow')?.checked;
            if (isShadowRemoval) {
                let workRGB = null, background = null, normalized = null;
                try {
                    workRGB = new cv.Mat();
                    cv.cvtColor(warped, workRGB, cv.COLOR_RGBA2RGB, 0);
                    // 對每個 channel 用大 kernel morphology close 估計背景光場
                    const bgChannels = new cv.MatVector();
                    cv.split(workRGB, bgChannels);
                    const shortSide = Math.min(warped.cols, warped.rows);
                    const k = Math.max(15, Math.floor(shortSide / 40) | 1); // 奇數
                    const morphK = cv.Mat.ones(k, k, cv.CV_8U);
                    background = new cv.MatVector();
                    for (let ch = 0; ch < 3; ch++) {
                        const bg = new cv.Mat();
                        const channel = bgChannels.get(ch);
                        cv.morphologyEx(channel, bg, cv.MORPH_CLOSE, morphK);
                        channel.delete();
                        cv.GaussianBlur(bg, bg, new cv.Size(0, 0), shortSide / 40, shortSide / 40);
                        background.push_back(bg);
                        bg.delete();
                    }
                    morphK.delete();
                    // 前景 / 背景 * 255：把光場除掉
                    normalized = new cv.MatVector();
                    for (let ch = 0; ch < 3; ch++) {
                        const fgF = new cv.Mat();
                        const bgF = new cv.Mat();
                        const fg = bgChannels.get(ch);
                        const bg = background.get(ch);
                        fg.convertTo(fgF, cv.CV_32F);
                        bg.convertTo(bgF, cv.CV_32F);
                        fg.delete();
                        bg.delete();
                        // 避免除以 0：透過 convertTo 對每個像素 +1
                        bgF.convertTo(bgF, cv.CV_32F, 1, 1);
                        const div = new cv.Mat();
                        cv.divide(fgF, bgF, div, 255, -1);
                        const out = new cv.Mat();
                        div.convertTo(out, cv.CV_8U);
                        normalized.push_back(out);
                        fgF.delete();
                        bgF.delete();
                        div.delete();
                        out.delete();
                    }
                    cv.merge(normalized, workRGB);
                    cv.cvtColor(workRGB, warped, cv.COLOR_RGB2RGBA, 0);
                    bgChannels.delete();
                } catch (err) {
                    console.warn('陰影校正失敗', err);
                } finally {
                    disposeCvResources(workRGB, background, normalized);
                }
            }

            await yieldToUI();

            // --------------------------------------------------
            // 步驟 3c：影像降噪 (bilateralFilter，保留邊緣)
            // --------------------------------------------------
            let denoiseVal = parseFloat(document.getElementById('slider_denoise').value) / 100.0;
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
            let b = parseFloat(document.getElementById('slider_b').value) / 100.0;
            let c = parseFloat(document.getElementById('slider_c').value) / 100.0;
            let s = parseFloat(document.getElementById('slider_s').value) / 100.0;
            let sharp = parseFloat(document.getElementById('slider_sharp').value) / 100.0;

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
            const isGrayscale = document.getElementById('chkGrayscale').checked;
            const isBinarize = document.getElementById('chkBinarize').checked;
            if (isGrayscale || isBinarize) {
                grayMat = new cv.Mat();
                cv.cvtColor(finalResult, grayMat, cv.COLOR_RGBA2GRAY, 0);
                if (isBinarize) {
                    // 自適應二值化：block size 依短邊動態調整，避免大解析度文件出現條紋
                    const shortSide = Math.min(grayMat.cols, grayMat.rows);
                    let block = Math.max(15, Math.floor(shortSide / 30));
                    if (block % 2 === 0) block += 1; // 必須為奇數
                    block = Math.min(block, 51);
                    cv.adaptiveThreshold(grayMat, grayMat, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, block, 8);
                }
                cv.cvtColor(grayMat, finalResult, cv.COLOR_GRAY2RGBA, 0);
            }

            // --------------------------------------------------
            // 步驟 8：輸出結果至畫布與清理記憶體
            // --------------------------------------------------
            if (isCancelled()) return;
            cv.imshow('offscreenCanvas', finalResult);
            document.getElementById('resultImage').src = document.getElementById('offscreenCanvas').toDataURL('image/jpeg', 0.95);
            document.getElementById('resultSize').textContent = ''; // 清空舊的檔案大小
            document.getElementById('resultResolution').textContent = `📐 圖片尺寸：${finalW} x ${finalH} 像素`;

            document.getElementById('editorCard').style.display = 'none';
            floatingControls.classList.remove('visible');
            document.body.classList.remove('controls-visible');
            document.getElementById('resultCard').style.display = 'block';
            resultSaved = false; // 每次新的裁切結果都重置保存狀態
            updateQualityCheckNotice();
            updatePdfCartVisibility();
            window.scrollTo({ top: 0, behavior: 'smooth' });

        } catch(err) {
            if (isCancelled()) return;
            console.error("OpenCV Processing Error:", err);
            alert("處理圖片時發生錯誤！");
        } finally {
            disposeCvResources(
                src, srcTri, dstTri, perspectiveTransform, warped, baseEnhanced,
                maxSharpened, sharpenKernel, tempImg, hsv, channels, saturationChannel,
                finalResult, grayMat
            );
            if (!isCancelled()) endProcessing();
        }
    });

    // ==========================================
    // 6. 檔案匯出與多頁 PDF 管理
    // ==========================================

    /** 將 Bytes 轉為人類可讀的 KB, MB 格式 */
    function formatBytes(bytes, decimals = 2) {
        if (bytes === 0) return '0 Bytes';
        const k = 1024;
        const dm = decimals < 0 ? 0 : decimals;
        const sizes = ['Bytes', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
    }


    // 處理下載圖片邏輯
    downloadJpgBtn.addEventListener('click', () => {
        const dataUrl = document.getElementById('resultImage').src;
        if (!dataUrl || (!dataUrl.startsWith('data:image') && !dataUrl.startsWith('blob:'))) return;

        // 將 Base64 轉換為 Blob 進行下載，解決手機瀏覽器因網址過長導致下載無反應的問題
        fetch(dataUrl)
            .then(res => res.blob())
            .then(blob => {
                document.getElementById('resultSize').textContent = `| 💾 檔案大小：${formatBytes(blob.size)}`;
                const blobUrl = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = blobUrl;
                link.download = 'id_card_processed.jpg';
                document.body.appendChild(link);
                link.click();
                document.body.removeChild(link);
                URL.revokeObjectURL(blobUrl); // 釋放記憶體
                resultSaved = true;
            });
    });

    // 處理分享圖片邏輯 (Web Share API)
    shareBtn.addEventListener('click', async () => {
        const dataUrl = document.getElementById('resultImage').src;
        if (!dataUrl || (!dataUrl.startsWith('data:image') && !dataUrl.startsWith('blob:'))) return;

        try {
            // 將 Base64 轉換回 File 物件以供分享
            const res = await fetch(dataUrl);
            const blob = await res.blob();
            const file = new File([blob], 'id_card_scan.jpg', { type: 'image/jpeg' });

            if (navigator.canShare && navigator.canShare({ files: [file] })) {
                await navigator.share({
                    title: '證件掃描',
                    files: [file]
                });
                resultSaved = true; // 使用者取消時 share() 會 reject，不會走到這裡
            } else {
                alert('您的裝置或瀏覽器不支援直接分享圖片檔案，請先使用下載按鈕。');
            }
        } catch (err) { console.error('分享失敗或已取消:', err); }
    });

    // 處理加入多頁文件邏輯
    addToPdfBtn.addEventListener('click', () => {
        const dataUrl = document.getElementById('resultImage').src;
        if (!dataUrl || (!dataUrl.startsWith('data:image') && !dataUrl.startsWith('blob:'))) return;

        state.pdfPages.push(dataUrl);
        pagesExported = false;
        pdfPageCount.textContent = state.pdfPages.length;
        resultSaved = true;
        // 觸發右下角 badge 飛入動畫
        pdfCart?.classList.add('is-bumping');
        setTimeout(() => pdfCart?.classList.remove('is-bumping'), 500);

        // 退回首頁準備掃描下一張
        document.getElementById('resultCard').style.display = 'none';
        document.getElementById('uploadCard').style.display = 'block';
        updatePdfCartVisibility();
        window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    // 處理清空多頁文件邏輯
    btnClearPdfCart.addEventListener('click', () => {
        if (confirm(`確定要清空已掃描的 ${state.pdfPages.length} 頁文件嗎？`)) {
            state.pdfPages = [];
            pdfPageCount.textContent = '0';
            updatePdfCartVisibility();
        }
    });

    // 處理匯出多頁 PDF 邏輯
    btnGenerateMultiPdf.addEventListener('click', async () => {
        if (state.pdfPages.length === 0) return;

        btnGenerateMultiPdf.disabled = true;
        btnGenerateMultiPdf.textContent = '⏳ 處理中...';

        // 依序將陣列中的圖片畫入 PDF 中
        try {
            const jsPDF = await getJsPdfConstructor();
            const pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4' });
            const A4_WIDTH = 210, A4_HEIGHT = 297, MARGIN = 10;

            for (let i = 0; i < state.pdfPages.length; i++) {
                const img = await loadImageFromDataUrl(state.pdfPages[i]);
                if (i > 0) pdf.addPage(); // 第一頁不需要 addPage
                const imgRatio = img.width / img.height;
                let imgWidth = A4_WIDTH - MARGIN * 2;
                let imgHeight = imgWidth / imgRatio;

                    // 若圖片過長，限制其高度並等比縮小寬度，然後置中
                if (imgHeight > A4_HEIGHT - MARGIN * 2) {
                    imgHeight = A4_HEIGHT - MARGIN * 2;
                    imgWidth = imgHeight * imgRatio;
                }
                const x = (A4_WIDTH - imgWidth) / 2;
                pdf.addImage(img, 'JPEG', x, MARGIN, imgWidth, imgHeight);
            }

            pdf.save('multi_page_scan.pdf');
            pagesExported = true;
        } catch (err) {
            console.error('多頁 PDF 匯出失敗', err);
            alert('匯出 PDF 時發生錯誤，請稍後再試。');
        } finally {
            btnGenerateMultiPdf.disabled = false;
            btnGenerateMultiPdf.textContent = '📥 匯出 PDF';
        }
    });

    // 證件拼版：每 2 頁拼成一張 A4（上正面、下反面，實際大小）
    async function exportCardSheets() {
        if (state.pdfPages.length === 0) return;
        const labels = cardSheetButtons.map(btn => btn.textContent);
        cardSheetButtons.forEach(btn => { btn.disabled = true; btn.textContent = '⏳ 處理中...'; });
        try {
            const images = await Promise.all(state.pdfPages.map(loadImageFromDataUrl));

            const warnings = [];
            const notCards = images.flatMap((img, i) => (isCardShaped(img) ? [] : [i + 1]));
            if (notCards.length) {
                warnings.push(`第 ${notCards.join('、')} 頁不像證件的比例，會縮小到證件大小。`);
            }
            if (images.length % 2 === 1) {
                warnings.push(images.length === 1
                    ? '目前只有 1 頁，拼版會只有正面。'
                    : `共 ${images.length} 頁，最後一張 A4 會只有一面。`);
            }
            if (warnings.length && !confirm(`${warnings.join('\n')}\n仍要匯出嗎？`)) return;

            const pdf = await createCardSheetPdf(images);
            pdf.save('id_card_a4.pdf');
            pagesExported = true;
        } catch (err) {
            console.error('證件拼版匯出失敗', err);
            alert('匯出證件拼版時發生錯誤，請稍後再試。');
        } finally {
            cardSheetButtons.forEach((btn, i) => { btn.disabled = false; btn.textContent = labels[i]; });
        }
    }
    cardSheetButtons.forEach(btn => btn.addEventListener('click', exportCardSheets));
    document.getElementById('btnPreviewExportPdf').addEventListener('click', () => btnGenerateMultiPdf.click());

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
            renderPdfPreview();
        });
        return btn;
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
                img.style.width = '100%';
                img.style.display = 'block';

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
                delBtn.style.position = 'absolute';
                delBtn.style.top = '5px';
                delBtn.style.right = '5px';
                delBtn.style.width = '32px';
                delBtn.style.height = '32px';
                delBtn.style.padding = '0';
                delBtn.style.backgroundColor = 'rgba(220, 53, 69, 0.9)';
                delBtn.style.border = 'none';
                delBtn.style.borderRadius = '50%';
                delBtn.style.color = 'white';
                delBtn.style.cursor = 'pointer';
                delBtn.style.display = 'flex';
                delBtn.style.alignItems = 'center';
                delBtn.style.justifyContent = 'center';
                delBtn.style.fontSize = '0.9rem';

                delBtn.addEventListener('click', () => {
                    if (confirm(`確定要刪除第 ${index + 1} 頁嗎？`)) {
                        state.pdfPages.splice(index, 1);
                        pdfPageCount.textContent = state.pdfPages.length;
                        updatePdfCartVisibility();
                        renderPdfPreview(); // 刪除後立即重新渲染排版

                        // 如果刪到沒剩半頁，自動關閉預覽視窗
                        if (state.pdfPages.length === 0) {
                            setTimeout(() => {
                                pdfPreviewModal.style.display = 'none';
                                document.body.style.overflow = '';
                            }, 800); // 稍微延遲讓使用者看見空狀態提示
                        }
                    }
                });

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
        }
    }

    btnPreviewPdfCart.addEventListener('click', () => {
        renderPdfPreview();
        pdfPreviewModal.style.display = 'block';
        document.body.style.overflow = 'hidden'; // 防止預覽時背景網頁跟著滾動
    });

    btnClosePreview.addEventListener('click', () => {
        pdfPreviewModal.style.display = 'none';
        document.body.style.overflow = ''; // 恢復背景網頁滾動
    });

    // 處理單張下載 PDF 邏輯
    downloadPdfBtn.addEventListener('click', async () => {
        const imgData = document.getElementById('resultImage').src;
        if (!imgData || (!imgData.startsWith('data:image') && !imgData.startsWith('blob:'))) return;

        try {
            const jsPDF = await getJsPdfConstructor();
            const img = await loadImageFromDataUrl(imgData);
            const pdf = new jsPDF({
                orientation: 'p', // portrait (直向)
                unit: 'mm',
                format: 'a4'
            });

            const A4_WIDTH = 210;
            const A4_HEIGHT = 297;
            const MARGIN = 10;

            const imgRatio = img.width / img.height;
            let imgWidth = A4_WIDTH - MARGIN * 2;
            let imgHeight = imgWidth / imgRatio;

            // 若圖片過長，限制其高度並等比縮小寬度，然後置中
            if (imgHeight > A4_HEIGHT - MARGIN * 2) {
                imgHeight = A4_HEIGHT - MARGIN * 2;
                imgWidth = imgHeight * imgRatio;
            }
            const x = (A4_WIDTH - imgWidth) / 2;
            pdf.addImage(img, 'JPEG', x, MARGIN, imgWidth, imgHeight);
            pdf.save('id_card_scan.pdf');
            resultSaved = true;
        } catch (err) {
            console.error('PDF 匯出失敗', err);
            alert('匯出 PDF 時發生錯誤，請稍後再試。');
        }
    });

    // 處理重新調整邏輯
    reeditBtn.addEventListener('click', () => {
        document.getElementById('resultCard').style.display = 'none';
        document.getElementById('editorCard').style.display = 'block';
        updatePdfCartVisibility();
        window.scrollTo({ top: 0, behavior: 'smooth' }); // 平滑捲動回編輯區
    });

    // 處理重拍/退回首頁邏輯
    btnRetake.addEventListener('click', () => {
        cancelProcessing();
        document.getElementById('editorCard').style.display = 'none';
        document.getElementById('uploadCard').style.display = 'block';
        updatePdfCartVisibility();
        window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    // 結果圖點擊放大 / 再點縮回：省去 pinch-to-zoom 的複雜手勢，讓使用者能檢查文字細節
    const resultImageEl = document.getElementById('resultImage');
    resultImageEl?.addEventListener('click', () => {
        resultImageEl.classList.toggle('is-zoomed');
    });

    // 結果頁「下一張」：回到首頁繼續掃描下一份文件；若尚未保存則先確認
    const btnNextScan = document.getElementById('btnNextScan');
    if (btnNextScan) {
        btnNextScan.addEventListener('click', () => {
            if (!resultSaved) {
                const proceed = window.confirm('這張還沒下載也沒加入多頁，直接下一張就沒了。要繼續嗎？');
                if (!proceed) return;
            }
            document.getElementById('resultCard').style.display = 'none';
            document.getElementById('editorCard').style.display = 'none';
            document.getElementById('uploadCard').style.display = 'block';
            updatePdfCartVisibility();
            window.scrollTo({ top: 0, behavior: 'smooth' });
        });
    }

    return {
        onOpenCvReady,
        onOpenCvError,
        onOpenCvSlow,
        getUnsavedWork,
        disableUnloadWarning
    };
}
