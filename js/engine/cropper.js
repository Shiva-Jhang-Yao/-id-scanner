import { disposeCvResources } from '../detection/opencv.js';
import * as imageFilters from './image-filters.js';
import { decodePhoto } from '../image-loader.js';
import { encodeMat, readAroundCorners } from './pixels.js';

async function openOriginal({ file, fileWidth, fileHeight }) {
    const image = await decodePhoto(file);
    if (image.width === fileWidth && image.height === fileHeight) return image;
    image.close?.();
    throw new Error('原始照片的大小和載入時不同');
}

// 裁切並套用濾鏡。背景（worker）和主緒用同一份程式，結果才會一樣。
//
// 參數：
//   area     { photoWidth, photoHeight, turns, corners, width, height }：照片畫成多大、順時針轉幾次 90 度，
//            裁切框的左上、右上、右下、左下在哪裡，以及裁切結果的大小
//            有 file 時改讀原始照片（fileWidth × fileHeight）
//   filters  whiteBalance, shadow, denoise (0~1), brightness (0~2，1 = 不變), contrast (0~3), saturate (0~3),
//            sharp (0~2), grayscale, binarize, cleanEdges（圓角補白、去除邊緣細線）
export function createCropper(cv) {
    // 只換濾鏡時範圍不變，留著拉正後的圖，不用每次重新讀整張照片
    let warped = null; // { key, image, radii }
    function clear() {
        warped?.image.delete();
        warped = null;
    }

    async function warp(photo, area, cleanEdges) {
        const key = JSON.stringify([area, !!cleanEdges]);
        if (warped?.key === key) return warped;
        clear();
        const { width, height } = area;
        const original = area.file && await openOriginal(area);
        const mats = [];
        const keep = (mat) => { mats.push(mat); return mat; };
        const image = new cv.Mat();
        try {
            const { mat: source, corners } = readAroundCorners(cv, original || photo, area);
            keep(source);
            original?.close?.();
            const from = keep(cv.matFromArray(4, 1, cv.CV_32FC2, corners.flatMap(p => [p.x, p.y])));
            const to = keep(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, width - 1, 0, width - 1, height - 1, 0, height - 1]));
            const transform = keep(cv.getPerspectiveTransform(from, to));
            cv.warpPerspective(source, image, transform, new cv.Size(width, height), cv.INTER_CUBIC, cv.BORDER_CONSTANT, new cv.Scalar());
            const radii = cleanEdges ? imageFilters.findRoundedCorners(image, source, corners) : null;
            if (radii) imageFilters.removeEdgeLines(cv, image, source, transform, radii);
            warped = { key, image, radii };
            return warped;
        } catch (err) {
            image.delete();
            throw err;
        } finally {
            original?.close?.();
            disposeCvResources(...mats);
        }
    }

    // 依序套用，直接修改 image（RGBA）；temp 是可以重複使用的暫存空間
    function applyFilters(image, temp, filters) {
        if (filters.whiteBalance) imageFilters.whiteBalance(cv, image);
        if (filters.shadow) imageFilters.removeShadow(cv, image);
        if (filters.denoise > 0) {
            const strength = 30 + filters.denoise * 60;
            cv.cvtColor(image, image, cv.COLOR_RGBA2RGB);
            cv.bilateralFilter(image, temp, 5 + 2 * Math.floor(filters.denoise * 3), strength, strength);
            cv.cvtColor(temp, image, cv.COLOR_RGB2RGBA);
        }
        if (filters.sharp > 0) {
            cv.GaussianBlur(image, temp, new cv.Size(0, 0), 1.5, 1.5);
            cv.addWeighted(image, 1 + filters.sharp, temp, -filters.sharp, 0, image);
        }
        if (filters.saturate !== 1) {
            cv.cvtColor(image, temp, cv.COLOR_RGBA2RGB);
            cv.cvtColor(temp, temp, cv.COLOR_RGB2HSV);
            const { data } = temp;
            const saturation = Uint8ClampedArray.from({ length: 256 }, (_, value) => value * filters.saturate);
            for (let i = 1; i < data.length; i += 3) data[i] = saturation[data[i]];
            cv.cvtColor(temp, temp, cv.COLOR_HSV2RGB);
            cv.cvtColor(temp, image, cv.COLOR_RGB2RGBA);
        }
        if (filters.brightness !== 1 || filters.contrast !== 1) {
            // 只調 RGB（連 alpha 一起調，存 JPG 時會再變暗一次）；
            // 公式比照預覽用的 CSS brightness() → contrast()
            cv.cvtColor(image, image, cv.COLOR_RGBA2RGB);
            image.convertTo(image, -1, filters.brightness, 0);
            image.convertTo(image, -1, filters.contrast, 127.5 * (1 - filters.contrast));
            cv.cvtColor(image, image, cv.COLOR_RGB2RGBA);
        }
        if (filters.grayscale || filters.binarize) {
            cv.cvtColor(image, temp, cv.COLOR_RGBA2GRAY);
            if (filters.binarize) imageFilters.binarize(cv, temp, image);
            cv.cvtColor(temp, image, cv.COLOR_GRAY2RGBA);
        }
    }

    // 回傳 { blob, width, height }
    async function crop(photo, area, filters) {
        const { width, height } = area;
        const { image: original, radii } = await warp(photo, area, filters.cleanEdges);
        const image = new cv.Mat(), temp = new cv.Mat();
        try {
            original.copyTo(image);
            applyFilters(image, temp, filters);
            if (radii) imageFilters.fillRoundedCorners(image, radii);
            const png = filters.binarize && await imageFilters.encodeGrayPng(image.data, width, height);
            return { blob: png || await encodeMat(image, 'image/jpeg', 0.95), width, height };
        } finally {
            disposeCvResources(image, temp);
        }
    }

    return { crop, clear };
}
