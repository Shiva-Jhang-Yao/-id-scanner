# 📱 手機證件掃描器 (ID Card Scanner PWA)

純前端、100% 離線、隱私第一的證件 / 文件掃描 Web App。打開網址就用，不需要下載 App，照片絕不上傳。

**線上體驗：** [https://shiva-jhang-yao.github.io/-id-scanner/](https://shiva-jhang-yao.github.io/-id-scanner/)

---

## ✨ 核心特色

- **🔒 絕對隱私**：所有影像處理都在你手機的瀏覽器完成，照片從未離開裝置；另外由瀏覽器的安全規則（CSP）擋下網頁對其他網站的連線。
- **📷 一鍵拍攝到 PDF**：拍照 → 自動抓邊 → 微調 → 匯出 JPG / PDF，三步搞定。
- **🧠 多演算法邊界偵測**：預設自動，抓不準時可以在「進階」換方式：
  - **自動**：三種演算法一起找候選框，沿四邊精修後，檢查內外是否真的有明暗或顏色落差，挑出最外層的紙邊（圓角證件也適用）
  - **直線邊 (Canny + Hough)**：適合證件、名片等邊界筆直的文件
  - **乾淨背景 (Canny + 輪廓)**：適合背景乾淨、外框明顯的情境
  - **雜亂背景 (RANSAC 直線擬合)**：適合背景複雜、光影多的情境
- **🎯 直接拖曳 + 磁性吸附**：在角點附近按下就能拖，手指不用對準、也不會擋住角點；輕點只會選取，不怕誤觸推歪。放開時沿兩側的紙邊精修並求交點。
- **🌗 專業級影像後處理**：
  - 陰影 / 光場校正（morphology background + 除法）
  - Gray-world 自動白平衡
  - Bilateral Filter 保邊降噪
  - Unsharp Mask 銳化
  - 自適應二值化（block size 依短邊動態）
  - 邊角修飾：圓角證件的四角自動塗白，並去除邊緣露出桌面的細線
- **⬛ 遮蓋個資**：自動標出文字和 QR code 的位置，點一下就遮蓋；也可以用手指拖出黑框。可移動、縮放、復原。只判斷位置、不辨識內容，全程在手機上處理。輸出時直接把像素改成黑色，不是疊加的圖層，無法還原。
- **💧 浮水印**：斜向鋪滿「僅供○○使用」與日期，文字、大小、濃淡可調，降低證件影本被挪用的風險。
- **📄 多頁掃描**：右下角浮動 badge 累積多頁，一鍵合併匯出 A4 PDF。匯出後再掃時，會先問是新的一份還是接在後面，不同人的證件才不會混在一起。
- **🖼️ 相簿一次選多張**：選好後一張接一張處理，每張都能確認裁切範圍，也可以略過；全部完成後直接顯示多頁預覽。
- **🏷️ 自訂檔名**：下載和分享的檔案自動命名為「名稱_日期」，例如「身分證_20261223.pdf」。
- **📤 直接分享**：JPG、PDF、多頁文件和證件拼版都能直接傳到 LINE、Email 等 App（需要瀏覽器支援分享檔案；不支援分享 PDF 的瀏覽器會改為下載）。
- **🪪 證件正反面模式**：首頁按一下就開始，引導你先掃正面、再掃反面，直接得到一張 A4。反面會沿用正面的濾鏡和浮水印，也可以重拍、對調；相簿可以一次選兩張。
- **🖨️ 實際大小拼版**：正面、反面以實際大小（證件 85.6 × 54 mm、名片 90 × 54 mm）排在同一張 A4，直接列印就是影本。
- **📱 PWA 體驗**：可加到主畫面、離線可用、獨立 App 圖示、全螢幕 standalone；有新版本時會跳出提示，按一下就更新。

---

## 🛠️ 技術棧

- **前端**：純 HTML / CSS / Vanilla JS (ES modules)
- **影像處理**：OpenCV.js 4.8.0 (WASM)，與 jsPDF 一起放在 `vendor/`，執行時不連任何第三方網站
- **效能**：Web Worker + 內建 Mat pool（`(rows, cols, type)` 快取、cap 8），主緒不被影像運算卡死
- **PWA**：Service Worker 預快取所有資源、離線可用
- **開發**：Python 3 內建 HTTPS 伺服器（`serve.py`）方便手機透過同 Wi-Fi 熱點測試

沒有後端、沒有雲端、沒有帳號系統，也沒有 AI 模型下載（早期版本用過 YOLOv8-tfjs，已於 v2.2 完全移除）。

---

## 🚀 本機開發 / 手機測試

因為手機瀏覽器需要 HTTPS 才能開相機權限，附一支 Python 腳本一鍵起 HTTPS 伺服器：

```bash
python serve.py
```

- 預設 port 8443（`python serve.py 9443` 可指定其他 port）
- 若沒有 `cert.pem` / `key.pem` 會自動用 `cryptography` 套件產一組（也支援 openssl CLI）
- 啟動後會列出電腦所有區網 IP；手機連到**同一個 Wi-Fi**（例如手機開熱點）即可透過 `https://<內網IP>:8443/` 開啟
- 首次連線瀏覽器會警告憑證不受信任 → 進階 → 繼續前往
- 只提供網站本身的檔案（清單在 `serve.py` 的 `PUBLIC_FILES` / `PUBLIC_DIRS`），憑證私鑰、`.git` 與資料集不會外流

`cert.pem` / `key.pem` 已在 `.gitignore` 排除，不會上傳。

---

## ✅ 自動測試

App 本身不需要安裝任何東西，只有執行測試時才需要 Node.js 22：

```bash
npm ci
npx playwright install chromium   # 第一次執行時
npm test                          # 全部測試
npm run test:unit                 # 只跑單元測試，約 1 秒
```

- `tests/unit/`：檔名、比例、拼版尺寸、浮水印文字，以及版本號與離線快取清單是否一致
- `tests/e2e/`：用 Chromium 實際操作 App，包含抓邊、裁切、旋轉、相簿多選、遮蓋、匯出、分享、返回鍵、離線與更新

測試照片都由程式即時畫出，專案裡沒有真實證件。每次開 PR 或更新 `main` 時，GitHub Actions 會自動執行。

---

## 📤 部署到 GitHub Pages

本專案是純靜態網站，不需要任何後端或建置步驟：

1. Fork 或複製到你自己的 repo
2. Settings → Pages → Source 選 `Deploy from a branch` → Branch 選 `main`、資料夾 `/(root)` → Save
3. 等 1-3 分鐘即可透過 `https://<你的帳號>.github.io/<repo-name>/` 開啟

Service Worker 有版本號機制，你更新程式碼時只要改 `sw.js` 裡的 `CACHE_NAME` 版本，使用者開啟 App（或隔一小時以上切回 App）時就會在背景下載新版，完成後跳出「有新版本可以使用」；按「更新」立即套用，不按則在所有分頁關閉後套用。

---

## 📐 專案結構

```
├─ index.html
├─ manifest.json
├─ sw.js                       # Service Worker (含 CACHE_NAME 版本)
├─ serve.py                    # 本機 HTTPS 開發伺服器
├─ icon.svg / icon-192.png / icon-512.png
├─ css/
│  └─ styles.css
├─ tests/                      # 自動測試（package.json、playwright.config.js 只供測試使用）
├─ vendor/                     # 第三方套件（檔名含版本號，升級時請換檔名並同步更新引用）
│  ├─ opencv-4.8.0.js          # https://docs.opencv.org/4.8.0/opencv.js (Apache-2.0)
│  └─ jspdf-2.5.1.umd.min.js   # npm jspdf@2.5.1 (MIT)
└─ js/
   ├─ app.js                   # 進入點
   ├─ canvas-editor.js         # 主邏輯：偵測 / 手勢 / UI
   ├─ card-mode.js             # 證件正反面模式：引導掃描兩面
   ├─ navigation.js            # 手機返回鍵：退回上一個畫面
   ├─ image-filters.js         # 白平衡 / 去除陰影 / 邊角修飾（worker、主緒、預覽共用）
   ├─ tone-preview.js          # 去除陰影與白平衡的即時預覽
   ├─ image-loader.js          # 圖片載入 + EXIF 方向處理
   ├─ aspect-ratio.js          # 自動比例：還原透視後判斷證件 / 名片 / A4
   ├─ file-name.js             # 檔名：名稱 + 日期，過濾不能用的字元
   ├─ markup.js                # 遮蓋個資與浮水印：繪製與輸出
   ├─ markup-editor.js         # 遮蓋個資與浮水印的編輯畫面（手勢、工具）
   ├─ text-finder.js           # 找出文字的位置，供點一下遮蓋使用（不辨識內容）
   ├─ pdf-export.js            # jsPDF 匯出
   ├─ preview-filter.js        # 濾鏡預覽備援 (Safari 不支援 ctx.filter)
   ├─ sharpness.js             # 模糊程度估計
   ├─ state.js / ui.js
   ├─ detection/
   │  ├─ document-detector.js  # 文件邊界偵測：找候選框、精修四邊、挑出紙邊
   │  └─ opencv.js             # OpenCV 相關 helper
   └─ workers/
      └─ opencv-worker.js      # Web Worker：warp + enhance pipeline
```

---

## 🧭 使用流程

1. **首頁**：拍攝或從相簿選取照片（相簿可以一次選多張）
2. **編輯頁**：
   - 自動抓邊後，拖曳紅點（角）或藍點（邊）調整；輕點一下會選取，並出現方向鍵可以微調。兩指可以放大
   - 濾鏡：亮度 / 對比 / 飽和度 / 銳化 / 降噪 + 黑白 / 文件強化 / 去除陰影 / 自動白平衡 / 邊角修飾。換照片時自動重置，勾選「下一張沿用」則保留
   - 進階：抓邊方式、裁切比例、輸出畫質、自動吸附。比例預設自動判斷證件、名片或 A4，也可以手動指定證件 / 名片 / A4 / 4:3 / 16:9 / 自由
3. **結果頁**：方向不對可以直接旋轉，遮蓋的位置會跟著轉。圖片下方可以一鍵切換原色 / 文件 / 黑白 / 去陰影，旋轉和遮蓋都會保留。可先填檔名（會自動加上日期），在畫面底部選 JPG 或 PDF 再分享或儲存，也可以加入多頁；點圖可放大檢視。按手機返回鍵會退回上一個畫面
4. **遮蓋個資 / 浮水印**（選用）：在結果頁加上，套用後可以再修改；重新裁切會清除，需要重新加上。多頁文件請在「加入多頁」之前先加好
5. **證件正反面**：首頁按「證件正反面」，依畫面指示掃完兩面就能分享或儲存。列印時請選「實際大小 / 100%」。一次要拼好幾張證件時，改用多頁：依序把正面、反面「加入多頁／證件拼版」→ 點右下角 badge → 「證件拼版 A4」。每 2 頁拼成一張，可用 ◀ ▶ 調整順序；列印時請選「實際大小 / 100%」

---

## 🗺️ 路線圖 (可能的方向)

- [ ] 即時相機取景時的邊框預覽（`getUserMedia` + 每幀低解析偵測）
- [ ] Tesseract.js OCR「複製文字」按鈕
- [ ] 多頁模式頂端 toggle：拍完自動加入、免每次按「加入多頁」
- [ ] 文字自動轉正（依水平線角度統計）

---

## 📝 授權

MIT。歡迎 fork、修改、二次發行；如果覺得有用給個 ⭐ 就好。
