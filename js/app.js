import { initScannerApp } from './canvas-editor.js';
import { registerServiceWorker, showUpdateToast, loadOpenCv } from './ui.js';

const scannerApp = initScannerApp();

// Keeps iOS Safari :active button feedback working without inline handlers.
document.body.addEventListener('touchstart', () => {}, { passive: true });

registerServiceWorker('./sw.js', {
    onUpdateReady: applyUpdate => showUpdateToast(() => {
        scannerApp.disableUnloadWarning();
        applyUpdate();
    }, scannerApp.getUnsavedWork)
});

loadOpenCv(new URL('../vendor/opencv-4.8.0.js', import.meta.url).href, {
    onReady: scannerApp.onOpenCvReady,
    onError: scannerApp.onOpenCvError,
    onSlow: scannerApp.onOpenCvSlow
});
