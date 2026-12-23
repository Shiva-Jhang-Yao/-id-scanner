import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyMarkup, fillBoxes, getWatermarkLabel, hasMarkup } from '../../js/markup.js';

const today = new Date(2026, 0, 5);

test('浮水印文字：日期補零，沒有文字時不只印日期', () => {
    assert.equal(getWatermarkLabel({ text: ' 僅供租屋使用 ', date: true }, today), '僅供租屋使用 2026/01/05');
    assert.equal(getWatermarkLabel({ text: '僅供租屋使用', date: false }, today), '僅供租屋使用');
    assert.equal(getWatermarkLabel({ text: '  ', date: true }, today), '');
});

test('沒有遮蓋和浮水印時視為沒有加註', () => {
    const markup = createEmptyMarkup();
    assert.equal(hasMarkup(markup), false);
    assert.equal(hasMarkup({ ...markup, boxes: [{ x: 0, y: 0, w: 1, h: 1 }] }), true);
    assert.equal(hasMarkup({ ...markup, watermark: { ...markup.watermark, text: '僅供租屋使用' } }), true);
});

test('遮蓋範圍往外取整數像素，邊緣才不會透出內容', () => {
    const calls = [];
    fillBoxes({ fillRect: (...args) => calls.push(args) }, [{ x: 10.6, y: 20.2, w: 5.1, h: 4.9 }]);
    assert.deepEqual(calls, [[10, 20, 6, 6]]);
});
