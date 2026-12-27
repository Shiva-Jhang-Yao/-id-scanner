// 發布前最容易漏掉的事：版本號只改一邊、新檔案忘了加進離線快取
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from '../server.js';

const read = file => readFileSync(path.join(ROOT, file), 'utf8');
const cachedFiles = [...read('sw.js').matchAll(/^\s*'\.\/([^']*)'/gm)].map(match => match[1]).filter(Boolean);

test('sw.js 與 index.html 的版本號相同', () => {
    const cacheVersion = read('sw.js').match(/CACHE_PREFIX\}(v\d+\.\d+\.\d+)`/)?.[1];
    const badgeVersion = read('index.html').match(/class="version-badge">\s*(v\d+\.\d+\.\d+)/)?.[1];
    assert.ok(cacheVersion, 'sw.js 找不到版本號');
    assert.equal(badgeVersion, cacheVersion);
});

test('離線快取清單裡的檔案都存在', () => {
    assert.ok(cachedFiles.length > 10);
    assert.deepEqual(cachedFiles.filter(file => !existsSync(path.join(ROOT, file))), []);
});

test('所有程式、樣式和字型都在離線快取清單裡', () => {
    const files = ['js', 'css', 'vendor'].flatMap(dir =>
        readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true })
            .filter(entry => entry.isFile() && /\.(js|css|woff2)$/.test(entry.name))
            .map(entry => path.relative(ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')));
    assert.deepEqual(files.filter(file => !cachedFiles.includes(file)), []);
});

test('manifest.json 的圖示都存在，離線快取和本機伺服器也都有', () => {
    const { icons, shortcuts } = JSON.parse(read('manifest.json'));
    const files = [...icons, ...shortcuts.flatMap(shortcut => shortcut.icons)].map(({ src }) => src.replace('./', ''));
    assert.ok(files.length > icons.length);
    assert.deepEqual(files.filter(file => !existsSync(path.join(ROOT, file)) || !cachedFiles.includes(file) || !read('serve.py').includes(`"${file}"`)), []);
});

test('網頁不引用第三方網站的程式或樣式', () => {
    assert.doesNotMatch(read('index.html'), /<(?:script|link)[^>]+(?:src|href)="(?:https?:)?\/\//);
});

test('提示和確認都用 App 自己的視窗', () => {
    const files = readdirSync(path.join(ROOT, 'js')).filter(file => file.endsWith('.js') && file !== 'ui.js'); // ui.js 裡的是給舊瀏覽器用的
    assert.deepEqual(files.filter(file => /(?<![\w.])(?:window\.)?(?:alert|confirm|prompt)\(/.test(read(`js/${file}`))), []);
});
