import test from 'node:test';
import assert from 'node:assert/strict';
import { getPageOrientation } from '../../js/pdf-export.js';
import { getDataUrlBytes, getExportSize } from '../../js/export-quality.js';
import { isExpired, MAX_AGE_MS } from '../../js/draft-store.js';

for (const [name, width, height, expected] of [
    ['A4 直式', 1000, 1414, 'p'],
    ['A4 橫式', 1414, 1000, 'l'],
    ['16:9 投影片', 1778, 1000, 'l'],
    ['接近正方形', 1100, 1000, 'p'],
    ['證件橫放', 1586, 1000, 'p'],
    ['名片橫放', 1667, 1000, 'p']
]) {
    test(`PDF 頁面方向：${name}`, () => assert.equal(getPageOrientation({ width, height }), expected));
}

test('檔案大小：只縮小、不放大，並維持比例', () => {
    assert.deepEqual(getExportSize(3000, 2000, 1500), { width: 1500, height: 1000 });
    assert.deepEqual(getExportSize(800, 1200, 1500), { width: 800, height: 1200 });
    assert.equal(getDataUrlBytes('data:image/jpeg;base64,QUJDREVG'), 6);
});

test('暫存：超過 24 小時就過期；手機時間往回調也視為過期', () => {
    const now = 1_800_000_000_000;
    assert.equal(isExpired(now - MAX_AGE_MS + 1000, now), false);
    assert.equal(isExpired(now - MAX_AGE_MS, now), true);
    assert.equal(isExpired(now + 60_000, now), true);
    assert.equal(isExpired(undefined, now), true);
});
