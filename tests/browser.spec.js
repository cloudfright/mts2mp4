import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const fixture = fileURLToPath(new URL('./fixtures/synthetic.mts', import.meta.url));

async function openApp(page) {
    await page.goto('/');
    await expect(page.locator('#file-picker')).toBeEnabled();
}

test('filters and selects clips, keeping the conversion count in sync', async ({ page }) => {
    const buffer = await readFile(fixture);
    await openApp(page);
    await expect(page.locator('#convert-button')).toBeDisabled();
    await page.locator('#file-picker').setInputFiles([
        { name: 'second.m2ts', mimeType: 'video/mp2t', buffer },
        { name: 'ignored.txt', mimeType: 'text/plain', buffer: Buffer.from('not a clip') },
        { name: 'first.MTS', mimeType: 'video/mp2t', buffer }
    ]);

    await expect(page.getByRole('status')).toHaveText('Found 2 clips.');
    await expect(page.locator('.clip-info strong')).toHaveText(['first.MTS', 'second.m2ts']);
    await expect(page.locator('#preview-progress')).toHaveAttribute('value', '2');
    await expect(page.locator('#preview-progress')).toHaveAttribute('max', '2');
    await expect(page.locator('#convert-button')).toHaveText('Convert selected (0)');
    await expect(page.locator('#convert-button')).toBeDisabled();

    await page.getByRole('checkbox', { name: 'Select first.MTS' }).check();
    await expect(page.locator('#convert-button')).toHaveText('Convert selected (1)');
    await expect(page.locator('#convert-button')).toBeEnabled();
    await page.getByRole('button', { name: 'Select all' }).click();
    await expect(page.locator('#convert-button')).toHaveText('Convert selected (2)');
    await page.getByRole('button', { name: 'Deselect all' }).click();
    await expect(page.locator('#convert-button')).toHaveText('Convert selected (0)');
    await expect(page.locator('#convert-button')).toBeDisabled();

    await page.locator('#file-picker').setInputFiles({
        name: 'ignored.txt', mimeType: 'text/plain', buffer: Buffer.from('not a clip')
    });
    await expect(page.getByRole('status')).toHaveText('No .MTS or .M2TS files found in that folder.');
    await expect(page.getByRole('heading', { name: 'Your clips will appear here' })).toBeVisible();
    await expect(page.locator('#convert-button')).toBeDisabled();
});

test('allows selection during previews but waits for failed previews before converting', async ({ page }) => {
    let releaseWorker;
    const workerGate = new Promise(resolve => { releaseWorker = resolve; });
    let workerRequested = false;
    await page.route('**/js/ffmpeg/worker.js', async route => {
        workerRequested = true;
        await workerGate;
        await route.continue();
    });

    await openApp(page);
    await page.locator('#file-picker').setInputFiles([
        { name: 'bad.mts', mimeType: 'video/mp2t', buffer: Buffer.from('not a transport stream') },
        { name: 'good.mts', mimeType: 'video/mp2t', buffer: await readFile(fixture) }
    ]);
    try {
        await expect.poll(() => workerRequested).toBe(true);
        await expect(page.locator('.clip-status').first()).toHaveText('Trying software preview...');
        await expect(page.locator('#preview-activity')).toBeVisible();
        await expect(page.locator('#preview-activity')).not.toHaveAttribute('value');
        await expect(page.locator('label[for="preview-activity"]')).toHaveText('Generating preview 1 of 2: bad.mts');
        await expect(page.locator('#preview-progress')).toHaveAttribute('value', '0');
        await page.getByRole('checkbox', { name: 'Select bad.mts' }).check();
        await expect(page.locator('#convert-button')).toHaveText('Convert selected (1)');
        await expect(page.locator('#convert-button')).toBeDisabled();
        await expect(page.locator('#file-picker')).toBeDisabled();
    } finally {
        releaseWorker();
    }

    await expect(page.getByRole('status')).toHaveText('Found 2 clips.');
    await expect(page.locator('#preview-activity')).toHaveCount(0);
    await expect(page.locator('#preview-progress')).toHaveAttribute('value', '2');
    await expect(page.locator('#preview-progress')).toHaveAttribute('max', '2');
    await expect(page.locator('.clip-status').first()).toContainText('Preview unavailable:');
    await expect(page.locator('.clip-status').last()).toHaveText('Ready');
    await expect(page.locator('#convert-button')).toBeEnabled();
});

test('shows visible activity while a single preview is being generated', async ({ page }) => {
    let releaseWorker;
    const workerGate = new Promise(resolve => { releaseWorker = resolve; });
    let workerRequested = false;
    await page.route('**/js/ffmpeg/worker.js', async route => {
        workerRequested = true;
        await workerGate;
        await route.continue();
    });

    await page.setViewportSize({ width: 820, height: 1180 });
    await openApp(page);
    await page.locator('#output-mode').selectOption('photos');
    await page.locator('#compatibility-mode').check();
    await page.locator('#file-picker').setInputFiles(fixture);
    try {
        await expect.poll(() => workerRequested).toBe(true);
        await expect(page.locator('label[for="preview-activity"]')).toHaveText('Generating preview 1 of 1: synthetic.mts');
        await expect(page.locator('#preview-activity')).toBeVisible();
        await expect(page.locator('#preview-activity')).not.toHaveAttribute('value');
        await expect(page.locator('#preview-progress')).toHaveAttribute('value', '0');
        await expect(page.locator('#preview-progress')).toHaveAttribute('max', '1');
        const bounds = await page.locator('#preview-activity').boundingBox();
        expect(bounds.y).toBeGreaterThanOrEqual(0);
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(1180);
    } finally {
        releaseWorker();
    }

    await expect(page.getByRole('status')).toHaveText('Found 1 clips.');
    await expect(page.locator('#preview-activity')).toHaveCount(0);
    await expect(page.locator('#preview-progress')).toHaveAttribute('value', '1');
});

test('shows conversion progress and restores exports until explicitly removed', async ({ page }) => {
    await page.addInitScript(() => {
        Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true });
        Object.defineProperty(navigator, 'share', {
            value: async () => { throw new DOMException('Canceled', 'AbortError'); },
            configurable: true
        });
    });
    await openApp(page);
    await page.locator('#file-picker').setInputFiles(fixture);
    await expect(page.getByRole('status')).toHaveText('Found 1 clips.');
    await page.locator('#output-mode').selectOption('photos');
    await page.getByRole('checkbox', { name: 'Select synthetic.mts' }).check();

    await page.evaluate(() => {
        const createWritable = FileSystemFileHandle.prototype.createWritable;
        FileSystemFileHandle.prototype.createWritable = async function (...args) {
            if (this.name === 'synthetic.mp4') {
                await new Promise(resolve => { window.releaseOutput = resolve; });
            }
            return createWritable.apply(this, args);
        };
        window.clipStatuses = [];
        new MutationObserver(() => {
            const text = document.querySelector('.clip-status')?.textContent;
            if (text) window.clipStatuses.push(text);
        }).observe(document.body, { childList: true, characterData: true, subtree: true });
    });
    await page.locator('#convert-button').click();
    await expect.poll(() => page.evaluate(() => typeof window.releaseOutput)).toBe('function');
    try {
        await expect(page.getByRole('status')).toHaveText('Converting 1 selected clips...');
        await expect(page.locator('#convert-button')).toBeDisabled();
        await expect(page.locator('#file-picker')).toBeDisabled();
        await expect(page.locator('#output-mode')).toBeDisabled();
        await expect(page.getByRole('checkbox', { name: 'Select synthetic.mts' })).toBeDisabled();
    } finally {
        await page.evaluate(() => window.releaseOutput());
    }

    await expect(page.getByRole('status')).toHaveText('Finished: 1 of 1 clips ready to share. See each clip for details.');
    expect(await page.evaluate(() => window.clipStatuses)).toContainEqual(expect.stringMatching(/^Converting\.\.\. \d+%$/));
    const beforeDownload = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Download' }).click();
    const original = await readFile(await (await beforeDownload).path());
    expect(original.length).toBeGreaterThan(0);

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Temporary exports' })).toBeVisible();
    await expect(page.locator('.exports strong')).toHaveText('synthetic.mp4');
    const restoredDownload = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Download' }).click();
    expect(await readFile(await (await restoredDownload).path())).toEqual(original);

    await page.getByRole('button', { name: 'Share / Save to Photos' }).click();
    await expect(page.getByRole('status')).toHaveText('Sharing was canceled. The temporary copy is still available.');
    await expect(page.getByRole('link', { name: 'Download' })).toBeVisible();
    await page.getByRole('button', { name: 'Remove temporary copy' }).click();
    await expect(page.getByRole('status')).toContainText('Temporary copy removed.');
    await expect(page.getByRole('heading', { name: 'Temporary exports' })).toHaveCount(0);
    await page.reload();
    await expect(page.locator('#file-picker')).toBeEnabled();
    await expect(page.getByRole('heading', { name: 'Temporary exports' })).toHaveCount(0);
});
