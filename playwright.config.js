// Main E2E suite. Run it through `npm run test:e2e` (scripts/run-e2e.js), which
// starts dev servers and sets BASE_URL; the defaults match its default ports.
const fs = require('fs');
const { chromium, devices } = require('@playwright/test');

const baseURL = process.env.BASE_URL || 'http://127.0.0.1:3011';

function resolveChromiumExecutable() {
    if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
        return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
    }
    try {
        const bundled = chromium.executablePath();
        if (bundled && fs.existsSync(bundled)) return undefined;
    } catch {}
    for (const candidate of ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome']) {
        if (fs.existsSync(candidate)) return candidate;
    }
    return undefined;
}

const executablePath = resolveChromiumExecutable();

module.exports = {
    testDir: './tests/e2e',
    testIgnore: ['real-player-flow.spec.js'],
    fullyParallel: true,
    workers: Number(process.env.PW_WORKERS || 2),
    timeout: 30000,
    retries: 0,
    use: {
        baseURL,
        headless: true,
        viewport: { width: 1280, height: 720 },
        trace: 'retain-on-failure',
        video: 'off',
        ...(executablePath ? { launchOptions: { executablePath } } : {}),
    },
    projects: [
        {
            name: 'chromium',
            use: { ...devices['Desktop Chrome'] },
        },
    ],
};
