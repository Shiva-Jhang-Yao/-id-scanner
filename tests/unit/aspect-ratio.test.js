import test from 'node:test';
import assert from 'node:assert/strict';
import { detectAspectRatio, estimateAspectRatio, getCropGeometry, getCutOffSides } from '../../js/aspect-ratio.js';

const WIDTH = 2250, HEIGHT = 3000;
const FOCAL = Math.hypot(WIDTH, HEIGHT) * 0.6; // 與程式假設的手機主鏡頭相同

// 模擬從斜上方拍一張長寬比為 ratio 的文件，回傳照片上的四個角。
// tilt：鏡頭傾斜角度；direction：往哪個方向傾斜（度）
function photograph(ratio, { tilt = 0, direction = 90, landscape = false } = {}) {
    const [w, h] = landscape ? [ratio, 1] : [1, ratio];
    const a = tilt * Math.PI / 180, d = direction * Math.PI / 180;
    const axis = [Math.cos(d), Math.sin(d)];
    const distance = ratio * FOCAL / (HEIGHT * 0.5);
    return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([x, y]) => {
        const along = x * axis[0] + y * axis[1], across = -x * axis[1] + y * axis[0];
        const flat = along * Math.cos(a), depth = distance + along * Math.sin(a);
        return {
            x: WIDTH / 2 + FOCAL * (flat * axis[0] - across * axis[1]) / depth,
            y: HEIGHT / 2 + FOCAL * (flat * axis[1] + across * axis[0]) / depth
        };
    });
}

for (const [label, ratio] of [['證件', 85.6 / 53.98], ['名片', 90 / 54], ['A4', 297 / 210]]) {
    for (const options of [{}, { tilt: 15 }, { tilt: 30 }, { tilt: 30, direction: 40 }, { tilt: 25, landscape: true }]) {
        test(`比例：${label} ${JSON.stringify(options)}`, () => {
            const points = photograph(ratio, options);
            assert.ok(Math.abs(estimateAspectRatio(points, WIDTH, HEIGHT) / ratio - 1) < 0.01);
            assert.equal(detectAspectRatio(points, WIDTH, HEIGHT).label, label);
        });
    }
}

test('比例：不像任何標準尺寸時依邊框', () => {
    const result = detectAspectRatio(photograph(3), WIDTH, HEIGHT);
    assert.equal(result.label, '依邊框');
    assert.ok(Math.abs(result.ratio - 3) < 0.03);
});

test('比例：角點重疊時不會算出奇怪的數字', () => {
    const point = { x: 100, y: 100 };
    assert.equal(detectAspectRatio([point, point, point, point], WIDTH, HEIGHT).ratio, 0);
});

test('比例：貼著照片外緣的邊視為沒拍完整，不套用標準尺寸', () => {
    const rect = (left, top, right, bottom) => [[left, top], [right, top], [right, bottom], [left, bottom]].map(([x, y]) => ({ x, y }));
    const sides = points => getCutOffSides(points, WIDTH, HEIGHT);
    assert.deepEqual(sides(rect(300, 300, 1500, 1997)), []);
    assert.deepEqual(sides(rect(0, 300, 1200, 1997)), ['左邊']);
    assert.deepEqual(sides(rect(1050, 1303, WIDTH, HEIGHT)), ['右邊', '下面']);
    assert.deepEqual(sides([{ x: 0, y: 900 }, { x: 900, y: 100 }, { x: 1800, y: 1000 }, { x: 900, y: 1900 }]), []); // 只有一個角碰到
    assert.equal(detectAspectRatio(rect(300, 300, 1500, 1997), WIDTH, HEIGHT).label, 'A4');
    assert.equal(detectAspectRatio(rect(0, 300, 1200, 1997), WIDTH, HEIGHT).label, '依邊框');
});

// 斜拍時直式文件的高度會縮短，在照片上可能比寬度還短，仍要裁成直式
for (const [label, ratio] of [['證件', 85.6 / 53.98], ['A4', 297 / 210]]) {
    for (const landscape of [false, true]) {
        test(`裁切大小：${landscape ? '橫' : '直'}式${label}，傾斜 0～55 度方向和比例都正確`, () => {
            for (const direction of [90, 0, 60]) {
                for (let tilt = 0; tilt <= 55; tilt += 5) {
                    const points = photograph(ratio, { tilt, direction, landscape });
                    const { width, height } = getCropGeometry(points, WIDTH, HEIGHT, ratio);
                    const expected = landscape ? ratio : 1 / ratio;
                    assert.ok(Math.abs(width / height / expected - 1) < 0.01, `傾斜 ${tilt}、方向 ${direction}：${width} × ${height}`);
                }
            }
        });
    }
}

test('裁切大小：自由比例照框的邊長；四角順序不影響結果', () => {
    const points = [[100, 100], [900, 100], [900, 400], [100, 400]].map(([x, y]) => ({ x, y }));
    const expected = { corners: points, width: 800, height: 300 };
    assert.deepEqual(getCropGeometry(points, WIDTH, HEIGHT, 0), expected);
    assert.deepEqual(getCropGeometry([points[2], points[0], points[3], points[1]], WIDTH, HEIGHT, 0), expected);
});
