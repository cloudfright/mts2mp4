import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';

const execFileAsync = promisify(execFile);
const fixture = new URL('./fixtures/synthetic.mts', import.meta.url);

async function selectClips(page, files, count, mode = 'photos') {
    await page.goto('/');
    await expect(page.locator('#file-picker')).toBeEnabled();
    await page.locator('#file-picker').setInputFiles(files);
    await expect(page.getByRole('status')).toContainText(`Found ${count} clip`);
    await page.locator('#output-mode').selectOption(mode);
    await page.getByRole('button', { name: 'Select all' }).click();
    await expect(page.locator('#convert-button')).toBeEnabled();
}

async function verifyMp4(path, audioCodec = 'aac') {
    const { stdout } = await execFileAsync('ffprobe', [
        '-v', 'error', '-count_packets', '-show_entries',
        'format=duration:stream=codec_name,codec_type,nb_read_packets', '-of', 'json', path
    ]);
    const metadata = JSON.parse(stdout);
    const video = metadata.streams.find(stream => stream.codec_type === 'video');
    const audio = metadata.streams.find(stream => stream.codec_type === 'audio');
    expect(video?.codec_name).toBe('h264');
    expect(audio?.codec_name).toBe(audioCodec);
    expect(Number(video.nb_read_packets)).toBeGreaterThan(0);
    expect(Number(audio.nb_read_packets)).toBeGreaterThan(0);
    expect(Number(metadata.format.duration)).toBeGreaterThan(1.7);
    expect(Number(metadata.format.duration)).toBeLessThan(2.4);
    await execFileAsync('ffmpeg', ['-v', 'error', '-xerror', '-i', path, '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-']);
}

test('converts an H.264 and AC-3 transport stream into a playable MP4', async ({ page }) => {
    await selectClips(page, fileURLToPath(fixture), 1);
    await page.locator('#convert-button').click();
    await expect(page.getByRole('status')).toContainText('Finished: 1 of 1 clips ready to share.');
    await expect(page.locator('.clip-status')).toHaveText('Ready to share: synthetic.mp4');

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Download' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('synthetic.mp4');
    await verifyMp4(await download.path());
});

test('reports invalid input without creating a completed export', async ({ page }) => {
    await selectClips(page, {
        name: 'invalid.mts',
        mimeType: 'video/mp2t',
        buffer: Buffer.from('not a transport stream')
    }, 1);
    await page.locator('#convert-button').click();
    await expect(page.getByRole('status')).toContainText('Finished: 0 of 1 clips ready to share.');
    await expect(page.locator('.clip-status')).toContainText('Failed:');
    await expect(page.getByRole('link', { name: 'Download' })).toHaveCount(0);
});

test('keeps exports with duplicate names separately', async ({ page }) => {
    const buffer = await readFile(fixture);
    const file = { name: 'duplicate.mts', mimeType: 'video/mp2t', buffer };
    await selectClips(page, [file, file], 2);
    await page.locator('#convert-button').click();
    await expect(page.getByRole('status')).toContainText('Finished: 2 of 2 clips ready to share.');
    await expect(page.getByRole('link', { name: 'Download' })).toHaveCount(2);
    await expect(page.locator('.exports strong')).toHaveText(['duplicate.mp4', 'duplicate.mp4']);
});

test('skips duplicate names rather than overwriting a desktop export', async ({ page }, testInfo) => {
    await page.addInitScript(() => {
        window.showDirectoryPicker = () => navigator.storage.getDirectory();
    });
    const buffer = await readFile(fixture);
    const file = { name: 'duplicate.mts', mimeType: 'video/mp2t', buffer };
    await selectClips(page, [file, file], 2, 'folder');
    await page.locator('#convert-button').click();
    await expect(page.getByRole('status')).toContainText('Finished: 1 of 2 clips saved.');
    await expect(page.locator('.clip-status')).toHaveText([
        'Saved duplicate.mp4',
        /Failed: duplicate\.mp4 already exists; skipped to prevent overwriting/
    ]);

    const bytes = await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const file = await (await root.getFileHandle('duplicate.mp4')).getFile();
        return Array.from(new Uint8Array(await file.arrayBuffer()));
    });
    const path = testInfo.outputPath('duplicate.mp4');
    await writeFile(path, Buffer.from(bytes));
    await verifyMp4(path, 'ac3');
});
