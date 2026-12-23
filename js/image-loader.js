export function canvasToBlobAsync(canvas, type = 'image/jpeg', quality = 0.95) {
    return new Promise(resolve => {
        canvas.toBlob(resolve, type, quality);
    });
}

function loadImageFromObjectUrl(url) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('圖片載入失敗'));
        image.src = url;
    });
}

// 解碼照片並依 EXIF 轉正。優先用 createImageBitmap；不支援時退回 <img>（瀏覽器會自動轉正）
async function decodePhoto(file) {
    if (typeof createImageBitmap === 'function') {
        try {
            return await createImageBitmap(file, { imageOrientation: 'from-image' });
        } catch (err) {
            console.warn('createImageBitmap 失敗，改用 <img> 讀取', err);
        }
    }
    const url = URL.createObjectURL(file);
    try {
        return await loadImageFromObjectUrl(url);
    } finally {
        URL.revokeObjectURL(url);
    }
}

// 照片太大時直接從解碼結果縮小，不先轉存成整張大圖：手機照片動輒上千萬畫素，多轉一次就要好幾秒
export async function prepareImageFile(file, {
    getSourceImageMaxDimension,
    setStatus,
    waitForPaint,
    formatDimensions
}) {
    const photo = await decodePhoto(file);
    try {
        const { width: originalWidth, height: originalHeight } = photo;
        const maxSourceDim = getSourceImageMaxDimension(originalWidth, originalHeight);
        const ratio = Math.min(1, maxSourceDim / Math.max(originalWidth, originalHeight));
        const sourceImageInfo = {
            originalWidth,
            originalHeight,
            workingWidth: Math.round(originalWidth * ratio),
            workingHeight: Math.round(originalHeight * ratio),
            maxSourceDim,
            wasPreScaled: ratio < 1
        };
        if (ratio === 1) return { file, sourceImageInfo };

        setStatus('正在最佳化圖片', `原始尺寸 ${formatDimensions(originalWidth, originalHeight)}，正在縮小到手機較穩定的處理尺寸。`);
        await waitForPaint();

        const canvas = document.createElement('canvas');
        canvas.width = sourceImageInfo.workingWidth;
        canvas.height = sourceImageInfo.workingHeight;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high'; // 縮小好幾倍時，細字才不會出現鋸齒
        ctx.drawImage(photo, 0, 0, canvas.width, canvas.height);
        const blob = await canvasToBlobAsync(canvas, 'image/jpeg', 0.95);
        if (!blob) throw new Error('圖片預縮放失敗');
        return { file: new File([blob], file.name, { type: 'image/jpeg' }), sourceImageInfo };
    } finally {
        photo.close?.(); // 立刻釋放整張大圖的記憶體
    }
}
