import { initScannerApp } from './canvas-editor.js';
import { registerServiceWorker, showUpdateToast } from './ui.js';

const scannerApp = initScannerApp();

// Keeps iOS Safari :active button feedback working without inline handlers.
document.body.addEventListener('touchstart', () => {}, { passive: true });

registerServiceWorker('./sw.js', {
    onUpdateReady: applyUpdate => showUpdateToast(() => {
        scannerApp.disableUnloadWarning();
        applyUpdate();
    }, scannerApp.getUnsavedWork)
});
