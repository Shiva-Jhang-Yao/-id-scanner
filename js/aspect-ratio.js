// 自動比例：從四個角點推算文件真正的長寬比，並對應到常見尺寸

// min ~ max 是推算值落在哪個範圍時採用。證件與名片只差 5%，以兩者中間為界
const PRESETS = [
    { label: 'A4', ratio: 1.414, min: 1.343, max: 1.485 },
    { label: '證件', ratio: 1.586, min: 1.507, max: 1.627 },
    { label: '名片', ratio: 90 / 54, min: 1.627, max: 1.72 }
];

// 手機主鏡頭約 26mm 等效焦距；換算成像素約為影像對角線的 0.6 倍
const FOCAL_PER_DIAGONAL = 0.6;

// 斜拍時遠端會縮短，直接量邊長會把 A4 誤認成證件，所以要還原透視再量。
// 作法：求「單位正方形 → 四邊形」的投影矩陣，兩個軸向量的長度比就是寬高比。
// 回傳長邊 / 短邊 (>= 1)；角點不合理時回傳 null
export function estimateAspectRatio(points, imageWidth, imageHeight) {
    const focal = Math.hypot(imageWidth, imageHeight) * FOCAL_PER_DIAGONAL;
    const cx = points.reduce((sum, p) => sum + p.x, 0) / 4;
    const cy = points.reduce((sum, p) => sum + p.y, 0) / 4;
    const [p0, p1, p2, p3] = [...points]
        .sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx))
        .map(p => ({ x: (p.x - imageWidth / 2) / focal, y: (p.y - imageHeight / 2) / focal }));

    const dx1 = p1.x - p2.x, dy1 = p1.y - p2.y;
    const dx2 = p3.x - p2.x, dy2 = p3.y - p2.y;
    const sx = p0.x - p1.x + p2.x - p3.x;
    const sy = p0.y - p1.y + p2.y - p3.y;
    const det = dx1 * dy2 - dx2 * dy1;
    const g = (sx * dy2 - dx2 * sy) / det;
    const h = (dx1 * sy - sx * dy1) / det;

    const width = Math.hypot(p1.x - p0.x + g * p1.x, p1.y - p0.y + g * p1.y, g);
    const height = Math.hypot(p3.x - p0.x + h * p3.x, p3.y - p0.y + h * p3.y, h);
    const ratio = Math.max(width, height) / Math.min(width, height);
    return Number.isFinite(ratio) ? ratio : null;
}

// 裁切框有哪幾邊貼著照片外緣，也就是文件可能沒拍到的那一側
export function getCutOffSides(points, imageWidth, imageHeight) {
    const margin = Math.max(imageWidth, imageHeight) * 0.004;
    const isOn = test => points.some((p, i) => test(p) && test(points[(i + 1) % points.length]));
    return [
        ['上面', p => p.y <= margin], ['右邊', p => p.x >= imageWidth - margin],
        ['下面', p => p.y >= imageHeight - margin], ['左邊', p => p.x <= margin]
    ].filter(([, test]) => isOn(test)).map(([name]) => name);
}

// 接近 A4、證件或名片就用標準比例，都不像則照推算出的比例。
// ratio 為 0 代表無法判斷，等同「自由比例」
export function detectAspectRatio(points, imageWidth, imageHeight) {
    const ratio = estimateAspectRatio(points, imageWidth, imageHeight);
    if (!ratio) return { label: '', ratio: 0 };
    // 沒拍完整的文件，看到的部分不是標準尺寸，硬套會變形
    if (getCutOffSides(points, imageWidth, imageHeight).length) return { label: '依邊框', ratio };
    const preset = PRESETS.find(p => ratio >= p.min && ratio < p.max);
    return preset || { label: '依邊框', ratio };
}
