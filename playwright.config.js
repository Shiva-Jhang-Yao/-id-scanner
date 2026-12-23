import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.PORT) || 4173;

export default defineConfig({
    testDir: './tests/e2e',
    timeout: 60_000,
    expect: { timeout: 15_000 },
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 1 : 0,
    reporter: process.env.CI ? [['github'], ['list'], ['html', { open: 'never' }]] : 'list',
    use: {
        baseURL: `http://localhost:${PORT}`,
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        locale: 'zh-TW',
        serviceWorkers: 'block', // 只有 offline.spec.js 需要，其他測試擋掉才不會讀到舊快取
        trace: 'retain-on-failure',
        // 沒有 UTF-8 語系時，Chromium 會把中文檔名換成 download
        launchOptions: { env: { ...process.env, LC_ALL: 'C.UTF-8' } }
    },
    webServer: {
        command: `node tests/server.js ${PORT}`,
        port: PORT,
        reuseExistingServer: !process.env.CI
    }
});
