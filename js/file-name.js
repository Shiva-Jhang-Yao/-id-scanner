// 下載 / 分享的檔名：「名稱_日期.副檔名」，例如「身分證_20261223.pdf」

const MAX_LENGTH = 40;

function formatDate(date) {
    const pad = value => String(value).padStart(2, '0');
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

// 去掉檔名不能用的字元。瀏覽器遇到含有 / 或 .. 的檔名會拒絕分享
export function cleanFileName(name) {
    const cleaned = name
        .normalize('NFC')
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '') // 看不見的控制字元
        .replace(/[\\/:*?"<>|%#]/g, ' ')
        .replace(/\.(pdf|jpe?g)\s*$/i, '') // 使用者自己打了副檔名
        .replace(/\.{2,}/g, '.')
        .replace(/\s+/g, ' ');
    return Array.from(cleaned).slice(0, MAX_LENGTH).join('').replace(/^[\s.]+|[\s.]+$/g, '');
}

// 名稱後面要接的日期；使用者自己打了今天的日期時不重複加
export function getDateSuffix(name, today = new Date()) {
    const date = formatDate(today);
    return cleanFileName(name).includes(date) ? '' : `_${date}`;
}

export function buildFileName(name, fallback, extension, today = new Date()) {
    const base = cleanFileName(name) || fallback;
    return `${base}${getDateSuffix(base, today)}.${extension}`;
}
