import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const fixture = fileURLToPath(new URL('./fixtures/synthetic.mts', import.meta.url));

async function openApp(page) {
    await page.goto('/');
    await expect(page.locator('#file-picker')).toBeEnabled();
}

async function seedTemporaryExports(page) {
    await openApp(page);
    await page.evaluate(async () => {
        const origin = await navigator.storage.getDirectory();
        const root = await origin.getDirectoryHandle('avchd-prototype-exports-v1', { create: true });
        const entries = [
            { id: '11111111-1111-4111-8111-111111111111', name: 'first.mp4', data: 'first video', complete: true },
            { id: '22222222-2222-4222-8222-222222222222', name: 'second.mp4', data: 'second video', complete: true },
            { id: '33333333-3333-4333-8333-333333333333', name: 'partial.mp4', complete: false }
        ];
        for (const entry of entries) {
            const directory = await root.getDirectoryHandle(entry.id, { create: true });
            const write = async (name, data) => {
                const handle = await directory.getFileHandle(name, { create: true });
                const stream = await handle.createWritable();
                await stream.write(data);
                await stream.close();
            };
            await write('export.json', JSON.stringify({ name: entry.name, complete: entry.complete }));
            if (entry.complete) await write(entry.name, entry.data);
        }
    });
    await page.reload();
    await expect(page.locator('.export')).toHaveCount(3);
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

test('downloads completed exports individually and confirms deleting all copies', async ({ page }) => {
    await seedTemporaryExports(page);
    const downloads = [];
    page.on('download', download => downloads.push(download));
    await page.getByRole('button', { name: 'Download all' }).click();
    await expect.poll(() => downloads.length).toBe(2);
    await expect(page.getByRole('status')).toContainText('Allow multiple downloads');
    const contents = new Map();
    for (const download of downloads) {
        contents.set(download.suggestedFilename(), await readFile(await download.path(), 'utf8'));
    }
    expect(contents).toEqual(new Map([['first.mp4', 'first video'], ['second.mp4', 'second video']]));

    let confirmation;
    page.once('dialog', async dialog => {
        confirmation = dialog.message();
        await dialog.dismiss();
    });
    await page.getByRole('button', { name: 'Delete all temp copies' }).click();
    expect(confirmation).toContain('including incomplete conversions');
    await expect(page.locator('.export')).toHaveCount(3);

    await page.evaluate(() => {
        const removeEntry = FileSystemDirectoryHandle.prototype.removeEntry;
        FileSystemDirectoryHandle.prototype.removeEntry = async function (name, options) {
            if (!window.releaseDeletion) {
                await new Promise(resolve => { window.releaseDeletion = resolve; });
            }
            return removeEntry.call(this, name, options);
        };
    });
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Delete all temp copies' }).click();
    try {
        await expect.poll(() => page.evaluate(() => typeof window.releaseDeletion)).toBe('function');
        await expect(page.getByRole('button', { name: 'Download all' })).toBeDisabled();
        await expect(page.getByRole('button', { name: 'Delete all temp copies' })).toBeDisabled();
        await expect(page.locator('#file-picker')).toBeDisabled();
        await expect(page.getByRole('link', { name: 'Download' })).toHaveCount(0);
    } finally {
        await page.evaluate(() => window.releaseDeletion());
    }
    await expect(page.getByRole('status')).toContainText('Removed 3 temporary copies');
    await expect(page.getByRole('heading', { name: 'Temporary exports' })).toHaveCount(0);
    await page.reload();
    await expect(page.locator('#file-picker')).toBeEnabled();
    await expect(page.getByRole('heading', { name: 'Temporary exports' })).toHaveCount(0);
});

test('reports when a bulk download request fails', async ({ page }) => {
    await seedTemporaryExports(page);
    await page.evaluate(() => {
        const click = HTMLAnchorElement.prototype.click;
        let attempts = 0;
        HTMLAnchorElement.prototype.click = function () {
            if (++attempts === 2) throw new Error('Download rejected');
            return click.call(this);
        };
    });
    await page.getByRole('button', { name: 'Download all' }).click();
    await expect(page.getByRole('status')).toContainText('Could not request all downloads after 1 of 2: Download rejected');
    await expect(page.locator('.export')).toHaveCount(3);
});

test('reports partial bulk deletion and retains copies that could not be removed', async ({ page }) => {
    await seedTemporaryExports(page);
    await page.evaluate(() => {
        const removeEntry = FileSystemDirectoryHandle.prototype.removeEntry;
        FileSystemDirectoryHandle.prototype.removeEntry = function (name, options) {
            if (name === '22222222-2222-4222-8222-222222222222') {
                return Promise.reject(new Error('Storage denied'));
            }
            return removeEntry.call(this, name, options);
        };
    });
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Delete all temp copies' }).click();
    await expect(page.getByRole('status')).toContainText('Removed 2 temporary copies; 1 could not be removed: second.mp4: Storage denied');
    await expect(page.locator('.exports strong')).toHaveText('second.mp4');
    await page.reload();
    await expect(page.locator('.exports strong')).toHaveText('second.mp4');
});
