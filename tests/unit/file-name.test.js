import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFileName, getDateSuffix } from '../../js/file-name.js';

const today = new Date(2026, 11, 3, 0, 5); // 月、日都要補零
const cases = [
    ['沒有填寫', '', '掃描_20261203.pdf'],
    ['只有空白', '   ', '掃描_20261203.pdf'],
    ['一般名稱', '身分證', '身分證_20261203.pdf'],
    ['檔名不能用的字元', 'a/b\\c:d*e?f"g<h>i|j', 'a b c d e f g h i j_20261203.pdf'],
    ['路徑', '../../etc', 'etc_20261203.pdf'],
    ['只有點', '..', '掃描_20261203.pdf'],
    ['自己打了副檔名', '租約.pdf', '租約_20261203.pdf'],
    ['大寫副檔名', 'photo.JPG ', 'photo_20261203.pdf'],
    ['已經有今天的日期', '存摺 20261203', '存摺 20261203.pdf'],
    ['名稱中間的點', 'v1.2 稿', 'v1.2 稿_20261203.pdf'],
    ['開頭和結尾的點', '.hidden.', 'hidden_20261203.pdf'],
    ['看不見的方向控制字元', 'a\u202egpj.exe', 'agpj.exe_20261203.pdf'],
    ['換行', 'a\nb\tc', 'a b c_20261203.pdf']
];

for (const [title, name, expected] of cases) {
    test(`檔名：${title}`, () => {
        assert.equal(buildFileName(name, '掃描', 'pdf', today), expected);
    });
}

test('很長的名稱會截短，而且不會切壞 emoji', () => {
    const fileName = buildFileName('😀'.repeat(60), '掃描', 'pdf', today);
    assert.ok(Buffer.byteLength(fileName) <= 255);
    assert.ok(fileName.isWellFormed());
});

test('畫面上顯示的日期與檔名一致', () => {
    assert.equal(getDateSuffix('身分證', today), '_20261203');
    assert.equal(getDateSuffix('身分證20261203', today), '');
});
