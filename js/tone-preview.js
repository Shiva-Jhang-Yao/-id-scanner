import './image-filters.js';
import { orderClockwise } from './detection/document-detector.js';
import { disposeCvResources } from './detection/opencv.js';

const MAX_DIM = 1000;

// 「去除陰影 / 自動白平衡」的預覽：把裁切框內的內容拉正、套用與裁切相同的處理，再貼回原本的位置。
// 回傳 { canvas, x, y, width, height }（原圖座標），裁切框以外是透明的。
export function renderTonePreview(cv, image, points, { whiteBalance, shadow }) {
    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    const x = Math.max(0, Math.floor(Math.min(...xs))), y = Math.max(0, Math.floor(Math.min(...ys)));
    const width = Math.min(image.width, Math.ceil(Math.max(...xs))) - x;
    const height = Math.min(image.height, Math.ceil(Math.max(...ys))) - y;
    const scale = Math.min(1, MAX_DIM / Math.max(width, height));

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext('2d').drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height);

    const quad = orderClockwise(points).map(p => ({ x: (p.x - x) * scale, y: (p.y - y) * scale }));
    const side = (a, b) => Math.hypot(quad[a].x - quad[b].x, quad[a].y - quad[b].y);
    const w = Math.max(2, Math.round(Math.max(side(0, 1), side(2, 3))));
    const h = Math.max(2, Math.round(Math.max(side(1, 2), side(3, 0))));

    let src, quadMat, rectMat, toFlat, toPhoto, flat, result;
    try {
        src = cv.imread(canvas);
        quadMat = cv.matFromArray(4, 1, cv.CV_32FC2, quad.flatMap(p => [p.x, p.y]));
        rectMat = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w - 1, 0, w - 1, h - 1, 0, h - 1]);
        toFlat = cv.getPerspectiveTransform(quadMat, rectMat);
        toPhoto = cv.getPerspectiveTransform(rectMat, quadMat);
        flat = new cv.Mat();
        cv.warpPerspective(src, flat, toFlat, new cv.Size(w, h), cv.INTER_LINEAR, cv.BORDER_REPLICATE, new cv.Scalar());
        if (whiteBalance) globalThis.imageFilters.whiteBalance(cv, flat);
        if (shadow) globalThis.imageFilters.removeShadow(cv, flat);
        result = new cv.Mat();
        cv.warpPerspective(flat, result, toPhoto, new cv.Size(canvas.width, canvas.height),
            cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar(0, 0, 0, 0));
        cv.imshow(canvas, result);
    } finally {
        disposeCvResources(src, quadMat, rectMat, toFlat, toPhoto, flat, result);
    }
    return { canvas, x, y, width, height };
}
