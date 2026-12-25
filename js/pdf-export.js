const JSPDF_URL = new URL('../vendor/jspdf-2.5.1.umd.min.js', import.meta.url).href;

let jsPdfLoadPromise = null;

function loadScript(src) {
    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        script.onload = resolve;
        script.onerror = () => {
            script.remove();
            reject(new Error(`載入失敗：${src}`));
        };
        document.head.appendChild(script);
    });
}

export async function getJsPdfConstructor() {
    if (window.jspdf?.jsPDF) return window.jspdf.jsPDF;

    if (!jsPdfLoadPromise) {
        jsPdfLoadPromise = loadScript(JSPDF_URL).catch(err => {
            jsPdfLoadPromise = null; // 失敗不記住，下次點按可以重試
            throw err;
        });
    }

    await jsPdfLoadPromise;

    if (!window.jspdf?.jsPDF) {
        throw new Error('PDF 套件尚未載入完成');
    }

    return window.jspdf.jsPDF;
}

export function loadImageFromDataUrl(dataUrl) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('圖片載入失敗'));
        img.src = dataUrl;
    });
}

export function fitImageToA4(img, {
    pageWidth = 210,
    pageHeight = 297,
    margin = 10
} = {}) {
    const imgRatio = img.width / img.height;
    let imgWidth = pageWidth - margin * 2;
    let imgHeight = imgWidth / imgRatio;

    if (imgHeight > pageHeight - margin * 2) {
        imgHeight = pageHeight - margin * 2;
        imgWidth = imgHeight * imgRatio;
    }

    return {
        x: (pageWidth - imgWidth) / 2,
        y: margin,
        width: imgWidth,
        height: imgHeight
    };
}

// 橫的文件用橫式 A4，才不會縮在上半張。證件和名片維持直式，和一般影本一樣
export function getPageOrientation({ width, height }) {
    return width / height > 1.15 && !isCardShaped({ width, height }, 0.05) ? 'l' : 'p';
}

// 每張影像各佔一頁 A4，回傳 jsPDF 文件
export async function createA4Pdf(images) {
    const jsPDF = await getJsPdfConstructor();
    const pdf = new jsPDF({ orientation: getPageOrientation(images[0]), unit: 'mm', format: 'a4' });
    images.forEach((img, i) => {
        const orientation = getPageOrientation(img);
        if (i > 0) pdf.addPage('a4', orientation); // 第一頁不需要 addPage
        const box = fitImageToA4(img, orientation === 'l' ? { pageWidth: A4.height, pageHeight: A4.width } : undefined);
        pdf.addImage(img, 'JPEG', box.x, box.y, box.width, box.height);
    });
    return pdf;
}

// ---------- 證件正反面拼版 ----------

const A4 = { width: 210, height: 297 };
// 卡片實際尺寸 (mm)
const CARD_SIZES = [
    { long: 85.6, short: 53.98 }, // ISO/IEC 7810 ID-1：身分證、健保卡、駕照、信用卡
    { long: 90, short: 54 }       // 名片
];
const CARD_GAP = 20;

// 影像的長寬比與某個卡片尺寸相差多少（0.05 = 5%）；直放、橫放都算
function cardDifference({ width, height }, { long, short }) {
    const ratio = Math.max(width, height) / Math.min(width, height);
    return Math.abs(ratio / (long / short) - 1);
}

function closestCardSize(image) {
    return CARD_SIZES.reduce((best, size) => (cardDifference(image, size) < cardDifference(image, best) ? size : best));
}

// 長寬比是否接近證件或名片
export function isCardShaped(image, tolerance = 0.08) {
    return cardDifference(image, closestCardSize(image)) <= tolerance;
}

// 以實際大小放進卡片框內，維持原比例不變形；直放的影像使用直放的框
function fitToCard({ width, height }) {
    const { long, short } = closestCardSize({ width, height });
    const [boxW, boxH] = width >= height ? [long, short] : [short, long];
    const scale = Math.min(boxW / width, boxH / height);
    return { width: width * scale, height: height * scale };
}

// 一張 A4 放 1~2 面：上正面、下反面，整組置中。只有一面時仍放在正面的位置
export function layoutCardSheet(images) {
    const sizes = images.map(fitToCard);
    const [front, back = front] = sizes;
    const top = (A4.height - front.height - CARD_GAP - back.height) / 2;
    return sizes.map((size, i) => ({
        ...size,
        x: (A4.width - size.width) / 2,
        y: i === 0 ? top : top + front.height + CARD_GAP
    }));
}

// 每 2 張影像拼成一張 A4，回傳 jsPDF 文件
export async function createCardSheetPdf(images) {
    const jsPDF = await getJsPdfConstructor();
    const pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4' });
    // 請 PDF 閱讀器列印時預設不縮放，印出來才會是實際大小
    pdf.viewerPreferences({ PrintScaling: 'None' });
    pdf.setDrawColor(190);
    pdf.setLineWidth(0.1);

    for (let i = 0; i < images.length; i += 2) {
        if (i > 0) pdf.addPage();
        const sides = images.slice(i, i + 2);
        layoutCardSheet(sides).forEach((box, k) => {
            pdf.addImage(sides[k], 'JPEG', box.x, box.y, box.width, box.height);
            // 淺灰細框：白底證件印在白紙上才看得出邊界
            pdf.rect(box.x, box.y, box.width, box.height);
        });
    }
    return pdf;
}
