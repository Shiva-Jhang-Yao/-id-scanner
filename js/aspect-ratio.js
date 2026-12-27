// 自動比例：從四個角點推算文件真正的長寬比，並對應到常見尺寸

// min ~ max 是推算值落在哪個範圍時採用。證件與名片只差 5%，以兩者中間為界
const PRESETS = [
    { label: 'A4', ratio: 1.414, min: 1.343, max: 1.485 },
    { label: '證件', ratio: 1.586, min: 1.507, max: 1.627 },
    { label: '名片', ratio: 90 / 54, min: 1.627, max: 1.72 }
];

// 手機主鏡頭約 26mm 等效焦距；換算成像素約為影像對角線的 0.6 倍
const FOCAL_PER_DIAGONAL = 0.6;

// 順時針排序，並以照片中的「上方」當頂邊：[左上, 右上, 右下, 左下]，直式文件維持直式
export function orderCorners(points) {
    const cx = points.reduce((sum, p) => sum + p.x, 0) / 4;
    const cy = points.reduce((sum, p) => sum + p.y, 0) / 4;
    const sorted = [...points].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
    // 頂邊 = 最朝右的那條邊（順時針走時，頂邊由左往右、底邊由右往左）
    const rightward = sorted.map((p, i) => {
        const next = sorted[(i + 1) % 4];
        return (next.x - p.x) / (Math.hypot(next.x - p.x, next.y - p.y) || 1);
    });
    const topness = i => rightward[i] - rightward[(i + 2) % 4];
    const top = [0, 1, 2, 3].reduce((best, i) => (topness(i) > topness(best) ? i : best), 0);
    return [...sorted.slice(top), ...sorted.slice(0, top)];
}

// 斜拍時遠端會縮短，直接量邊長會把 A4 誤認成證件，所以要還原透視再量。
// 作法：求「單位正方形 → 四邊形」的投影矩陣，兩個軸向量的長度比就是寬高比。
// 回傳寬 / 高（橫式大於 1、直式小於 1）；角點不合理時回傳 null
function estimateWidthToHeight(points, imageWidth, imageHeight) {
    const focal = Math.hypot(imageWidth, imageHeight) * FOCAL_PER_DIAGONAL;
    const [p0, p1, p2, p3] = orderCorners(points)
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
    const ratio = width / height;
    return Number.isFinite(ratio) && ratio > 0 ? ratio : null;
}

// 長邊 / 短邊 (>= 1)；角點不合理時回傳 null
export function estimateAspectRatio(points, imageWidth, imageHeight) {
    const ratio = estimateWidthToHeight(points, imageWidth, imageHeight);
    return ratio && Math.max(ratio, 1 / ratio);
}

// 裁切結果要多大。ratio 是長邊 / 短邊；0 = 自由比例，照框的邊長。
// 回傳 { corners: 排好順序的四角, width, height }
export function getCropGeometry(points, imageWidth, imageHeight, ratio) {
    const corners = orderCorners(points);
    const [top, right, bottom, left] = corners.map((p, i) => Math.hypot(corners[(i + 1) % 4].x - p.x, corners[(i + 1) % 4].y - p.y));
    let width = Math.max(top, bottom), height = Math.max(left, right);
    if (ratio) {
        // 直式或橫式要看還原透視後的形狀：斜拍時直式文件的高度會縮短，在照片上可能比寬度還短
        const isLandscape = (estimateWidthToHeight(points, imageWidth, imageHeight) ?? width / height) >= 1;
        const target = isLandscape ? ratio : 1 / ratio;
        // 只放大被壓縮的那一邊，另一邊維持照片上的解析度
        if (width / height > target) height = width / target;
        else width = height * target;
    }
    return { corners, width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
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
