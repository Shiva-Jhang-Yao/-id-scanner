import test from 'node:test';
import assert from 'node:assert/strict';
import { isCardShaped, layoutCardSheet } from '../../js/pdf-export.js';

const near = (actual, expected, tolerance = 0.3) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} 應接近 ${expected}`);

for (const [name, image, width, height] of [
    ['證件橫放', { width: 1586, height: 1000 }, 85.6, 54],
    ['證件直放', { width: 1000, height: 1586 }, 54, 85.6],
    ['名片橫放', { width: 1667, height: 1000 }, 90, 54],
    ['名片直放', { width: 1000, height: 1667 }, 54, 90]
]) {
    test(`拼版：${name}以實際大小 (mm) 列印`, () => {
        assert.ok(isCardShaped(image));
        const [box] = layoutCardSheet([image]);
        near(box.width, width);
        near(box.height, height);
    });
}

test('拼版：正反面上下排列、不重疊、不超出 A4', () => {
    const card = { width: 1586, height: 1000 };
    const [front, back] = layoutCardSheet([card, card]);
    assert.ok(front.y > 0 && back.y >= front.y + front.height);
    assert.ok(back.y + back.height < 297);
    near(front.x + front.width / 2, 105);
});

test('拼版：A4 文件不算證件', () => {
    assert.equal(isCardShaped({ width: 1000, height: 1414 }), false);
});
