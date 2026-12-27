import { detectDocument, snapCorner } from '../detection/document-detector.js';
import { findTextRegions } from '../text-finder.js';
import { createCropper } from './cropper.js';

// 影像引擎會做的事。背景（worker）和主緒用同一份，由 index.js 決定在哪裡執行。
// 照片先用 setPhoto 交過來一次，之後的抓邊、吸附、裁切都用它
export function createTasks(cv) {
    const cropper = createCropper(cv);
    let photo = null;
    let detectionId = 0;

    // 裁切途中要等照片解碼；依序執行，才不會用到已經換掉的照片
    let previous = Promise.resolve();
    function inOrder(task) {
        const result = previous.then(task);
        previous = result.catch(() => {});
        return result;
    }

    return {
        setPhoto({ image }) {
            detectionId++; // 還在抓上一張的邊：停下來
            return inOrder(() => {
                cropper.clear();
                photo?.close?.();
                photo = image;
            });
        },
        // 回傳 { quad, score, method }，找不到時是 null
        detect(options) {
            const id = ++detectionId;
            return detectDocument(cv, photo, {
                ...options,
                pause: async () => {
                    await new Promise(resolve => setTimeout(resolve, 0)); // 讓步，才收得到新的工作
                    return id === detectionId;
                }
            });
        },
        // 依序吸附指定的角點，回傳每個角的新位置；沒有吸附的是 null
        snap({ points, indices, ...options }) {
            const current = points.map(point => ({ ...point }));
            return indices.map((index) => {
                const snapped = snapCorner(cv, photo, current, index, options);
                if (snapped) current[index] = snapped;
                return snapped;
            });
        },
        // 優先從原始照片裁切，文字比較清楚；讀不到時用縮小的照片
        crop: ({ original, working, filters }) => inOrder(async () => {
            if (original) {
                try {
                    return await cropper.crop(photo, original, filters);
                } catch (err) {
                    console.warn('無法從原始照片裁切，改用縮小的照片', err);
                }
            }
            return cropper.crop(photo, working, filters);
        }),
        findText({ image }) {
            try {
                return findTextRegions(cv, image);
            } finally {
                image.close?.();
            }
        }
    };
}
