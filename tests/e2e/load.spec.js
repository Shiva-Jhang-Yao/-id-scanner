import { test, expect } from '@playwright/test';
import { createPhoto, openApp } from './helpers.js';

// 用指定的最大邊長準備照片，回傳處理後的尺寸
async function prepare(page, buffer, maxDim) {
    return page.evaluate(async ({ base64, maxDim }) => {
        const { prepareImageFile } = await import('/js/image-loader.js');
        const photo = await (await fetch(`data:image/jpeg;base64,${base64}`)).blob();
        const { file, sourceImageInfo } = await prepareImageFile(new File([photo], 'photo.jpg', { type: 'image/jpeg' }), {
            getSourceImageMaxDimension: () => maxDim,
            setStatus() {},
            waitForPaint: async () => {},
            formatDimensions: () => ''
        });
        const image = new Image();
        image.src = URL.createObjectURL(file);
        await image.decode();
        return { width: image.naturalWidth, height: image.naturalHeight, sameFile: file.size === photo.size, info: sourceImageInfo };
    }, { base64: buffer.toString('base64'), maxDim });
}

// 在 JPEG 開頭插入 EXIF 方向 6（順時針轉 90 度才是正的）
function withOrientation(jpeg) {
    const exif = Buffer.from('ffe1002245786966000049492a00080000000100120103000100000006000000' + '00000000', 'hex');
    return Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);
}

const PHOTO = { width: 4000, height: 3000, quad: [[800, 700], [3200, 700], [3200, 2200], [800, 2200]] };

test('載入：大照片縮小到指定尺寸，並依 EXIF 轉正', async ({ page }) => {
    await openApp(page);
    const photo = await createPhoto(page, PHOTO);
    const plain = await prepare(page, photo, 3000);
    expect([plain.width, plain.height, plain.info.wasPreScaled]).toEqual([3000, 2250, true]);
    const rotated = await prepare(page, withOrientation(photo), 3000);
    expect([rotated.width, rotated.height]).toEqual([2250, 3000]);
    expect([rotated.info.originalWidth, rotated.info.originalHeight]).toEqual([3000, 4000]);
});

test('載入：不需要縮小的照片維持原檔', async ({ page }) => {
    await openApp(page);
    const small = await prepare(page, await createPhoto(page), 3000);
    expect([small.width, small.height, small.sameFile, small.info.wasPreScaled]).toEqual([1600, 1200, true, false]);
});
