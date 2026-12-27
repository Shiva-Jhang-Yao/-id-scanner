// maxError：容許的誤差。格紋上的證件頂端有深色橫條，和深色格子很像，有時會漏掉；這裡只檢查不會把整片桌巾當成紙。
// 邊界偵測的測試場景。照片由程式畫出來，亂數固定，每次都一樣
export const SCENES = [
    { name: '圓角證件、灰色桌面', kind: 'card', desk: 160, paper: 222 },
    { name: '圓角證件、淺色桌面', kind: 'card', desk: 222, paper: 240 },
    { name: '圓角證件、深色桌面', kind: 'card', desk: 70, paper: 225 },
    { name: '深色證件、淺色桌面', kind: 'card', desk: 225, paper: 110 },
    { name: '行事曆卡、內部有很多框線', kind: 'calendar', desk: 150, paper: 215, vignette: 0.3 },
    { name: '行事曆卡、旋轉 20 度', kind: 'calendar', desk: 160, paper: 220, rotate: 20, size: 0.45 },
    { name: '行事曆卡、斜拍', kind: 'calendar', desk: 165, paper: 220, perspective: 0.18 },
    { name: '行事曆卡、木紋桌面', kind: 'calendar', desk: 190, paper: 235, wood: 1.5 },
    { name: '白紙、淺色桌面', kind: 'letter', desk: 215, paper: 246, size: 0.75 },
    { name: '白紙、深色桌面', kind: 'letter', desk: 60, paper: 240, size: 0.75 },
    { name: '白紙、左邊沒拍到', kind: 'letter', desk: 60, paper: 240, size: 0.75, shift: [-420, 0], cutOff: true },
    { name: '白紙、上面沒拍到、淺色桌面', kind: 'letter', desk: 205, paper: 246, size: 0.75, shift: [0, -420], cutOff: true },
    { name: '白紙、下面只少一點', kind: 'letter', desk: 110, paper: 240, size: 0.75, shift: [0, 300], cutOff: true },
    { name: '白紙、右邊沒拍到、木紋桌面', kind: 'letter', desk: 170, paper: 244, size: 0.75, shift: [420, 0], wood: 1.5, cutOff: true },
    { name: '白紙、左上角沒拍到', kind: 'letter', desk: 60, paper: 240, size: 0.75, shift: [-400, -400], cutOff: true },
    { name: '證件、上面沒拍到', kind: 'card', desk: 70, paper: 225, shift: [0, -780], cutOff: true },
    { name: '圓角證件、細格紋桌巾', kind: 'card', desk: 60, paper: 180, check: 50, maxError: 0.04 },
    { name: '白紙、細格紋桌巾', kind: 'letter', desk: 120, paper: 245, size: 0.75, perspective: 0, check: 50 },
    { name: '圓角證件、放在只拍到一角的桌上', kind: 'card', desk: 60, paper: 235, table: 160 }
];

// 在瀏覽器裡執行（需要 window.cv）。回傳 { canvas, quad }，quad 為四角的正確位置；沒拍到的角在照片外面
export function drawScene(scene) {
    const { kind, desk, paper, rotate = 0, size = 0.55, perspective = 0.08, wood = 0, vignette = 0, noise = 4,
        shift = [0, 0], check = 0, table = 0 } = scene;
    const WIDTH = 1500, HEIGHT = 2000;
    const gray = v => `rgb(${v},${v},${v})`;
    let seed = 7932;
    const random = () => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return seed / 0x7fffffff;
    };
    const createCanvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });

    // 1. 文件本身
    const landscape = kind === 'card';
    const doc = landscape ? createCanvas(1360, 860) : createCanvas(860, 1360);
    const w = doc.width, h = doc.height;
    const ink = doc.getContext('2d');
    ink.fillStyle = gray(paper);
    ink.beginPath();
    ink.roundRect(0, 0, w, h, kind === 'letter' ? 0 : 60);
    ink.fill();
    ink.clip();
    if (kind === 'card') {
        ink.fillStyle = '#8a7466';
        ink.fillRect(w * 0.68, h * 0.22, w * 0.24, h * 0.5);
        ink.fillStyle = '#a33';
        ink.fillRect(0, 0, w, h * 0.12);
        ink.fillStyle = '#333';
        ink.font = '54px sans-serif';
        for (let i = 0; i < 5; i++) ink.fillText(`Name field ${i}`, w * 0.06, h * (0.27 + i * 0.14));
    } else if (kind === 'calendar') {
        for (let i = 0; i < 6; i++) {
            const x = 40 + (i % 2) * 400, y = 110 + Math.floor(i / 2) * 380;
            ink.fillStyle = '#4a8f96';
            ink.fillRect(x, y, 370, 48);
            ink.fillStyle = '#e8cf5a';
            ink.fillRect(x + 35, y + 70, 44, 230);
            ink.fillRect(x + 325, y + 70, 44, 230);
            ink.fillStyle = '#111';
            ink.font = 'bold 30px sans-serif';
            for (let d = 0; d < 35; d++) ink.fillText(String(d % 31 + 1), x + 38 + (d % 7) * 47, y + 105 + Math.floor(d / 7) * 46);
        }
    } else {
        ink.fillStyle = '#222';
        ink.font = '30px sans-serif';
        for (let i = 0; i < 24; i++) ink.fillText(`Lorem ipsum dolor sit amet consectetur ${i}`, 90, 130 + i * 48);
    }

    // 2. 桌面
    const photo = createCanvas(WIDTH, HEIGHT);
    const ctx = photo.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = gray(desk);
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    for (let i = 0; wood && i < 70; i++) {
        ctx.fillStyle = `rgba(100,70,40,${wood * (0.03 + 0.05 * random())})`;
        ctx.fillRect(0, i * 30 + random() * 12, WIDTH, 2 + random() * 5);
    }
    ctx.fillStyle = gray(desk + 60);
    for (let x = 0; check && x < WIDTH; x += check) {
        for (let y = x % (check * 2); y < HEIGHT; y += check * 2) ctx.fillRect(x, y, check, check);
    }
    if (table) {
        ctx.fillStyle = gray(table);
        ctx.fillRect(110, 220, WIDTH, HEIGHT);
    }

    // 3. 斜放、帶透視的文件
    const scale = size * (landscape ? WIDTH / w * 1.35 : HEIGHT / h);
    const angle = rotate * Math.PI / 180 + (random() - 0.5) * 0.08;
    const jitter = () => (random() - 0.5) * 40;
    const quad = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([x, y], i) => {
        const near = scale * (i < 2 ? 1 - perspective : 1 + perspective);
        return [
            WIDTH / 2 + shift[0] + near * (x * Math.cos(angle) - y * Math.sin(angle)) + jitter(),
            HEIGHT / 2 + shift[1] + near * (x * Math.sin(angle) + y * Math.cos(angle)) + jitter()
        ];
    });
    const { cv } = window;
    const source = cv.imread(doc), warped = new cv.Mat();
    const from = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w, 0, w, h, 0, h]);
    const to = cv.matFromArray(4, 1, cv.CV_32FC2, quad.flat());
    const transform = cv.getPerspectiveTransform(from, to);
    cv.warpPerspective(source, warped, transform, new cv.Size(WIDTH, HEIGHT), cv.INTER_AREA, cv.BORDER_CONSTANT, new cv.Scalar(0, 0, 0, 0));
    const layer = createCanvas(WIDTH, HEIGHT);
    layer.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(warped.data), WIDTH, HEIGHT), 0, 0);
    [source, warped, from, to, transform].forEach(mat => mat.delete());
    ctx.drawImage(layer, 0, 0);

    // 4. 鏡頭模糊、暗角、雜訊
    const canvas = createCanvas(WIDTH, HEIGHT);
    const out = canvas.getContext('2d', { willReadFrequently: true });
    out.filter = 'blur(1.2px)';
    out.drawImage(photo, 0, 0);
    const pixels = out.getImageData(0, 0, WIDTH, HEIGHT);
    for (let i = 0; i < pixels.data.length; i += 4) {
        const x = (i / 4) % WIDTH / WIDTH - 0.5, y = Math.floor(i / 4 / WIDTH) / HEIGHT - 0.5;
        const light = 1 - vignette * 2 * (x * x + y * y);
        const grain = (random() + random() + random() - 1.5) * 2 * noise;
        for (let ch = 0; ch < 3; ch++) pixels.data[i + ch] = pixels.data[i + ch] * light + grain;
    }
    out.putImageData(pixels, 0, 0);
    return { canvas, quad };
}
