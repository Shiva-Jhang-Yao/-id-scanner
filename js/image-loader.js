function loadImageFromObjectUrl(url) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('圖片載入失敗'));
        image.src = url;
    });
}

// 解碼照片並依 EXIF 轉正。優先用 createImageBitmap；不支援時退回 <img>（瀏覽器會自動轉正）。
// 用完要呼叫 close?.()，手機照片解碼後有幾十 MB
export async function decodePhoto(file) {
    if (typeof createImageBitmap === 'function') {
        try {
            return await createImageBitmap(file, { imageOrientation: 'from-image' });
        } catch (err) {
            if (typeof Image === 'undefined') throw err; // 背景執行緒沒有 <img>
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

// 複製一份照片檔：裁切、重新調整時都要再讀一次，手機上選取的檔案過一陣子可能就讀不到了
export async function keepPhotoFile(file) {
    return new File([await file.arrayBuffer()], file.name, { type: file.type });
}

// 照片很大時，調整和抓邊用縮小的版本（長邊最多 maxDimension），裁切才讀原始照片
export function getPhotoInfo({ width, height }, maxDimension) {
    const ratio = Math.min(1, maxDimension / Math.max(width, height));
    return {
        originalWidth: width,
        originalHeight: height,
        workingWidth: Math.round(width * ratio),
        workingHeight: Math.round(height * ratio)
    };
}
