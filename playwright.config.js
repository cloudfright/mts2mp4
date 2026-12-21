import { defineConfig } from '@playwright/test';

export default defineConfig({
    testDir: './tests',
    timeout: 90000,
    workers: 1,
    use: {
        baseURL: 'http://127.0.0.1:5187',
        browserName: 'chromium'
    },
    webServer: {
        command: 'dotnet run --no-launch-profile --urls http://127.0.0.1:5187',
        url: 'http://127.0.0.1:5187',
        timeout: 120000,
        reuseExistingServer: false
    }
});
