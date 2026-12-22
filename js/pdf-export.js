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
