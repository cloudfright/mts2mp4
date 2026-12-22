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

test('compatibility mode deinterlaces and re-encodes an interlaced clip', async ({ page }, testInfo) => {
    const input = testInfo.outputPath('interlaced.mts');
    const subtitles = testInfo.outputPath('subtitles.sup');
    const segment = (type, payload) => {
        const header = Buffer.alloc(13);
        header.write('PG');
        header.writeUInt32BE(90000, 2);
        header.writeUInt32BE(90000, 6);
        header.writeUInt8(type, 10);
        header.writeUInt16BE(payload.length, 11);
        return Buffer.concat([header, payload]);
    };
    const composition = Buffer.alloc(11);
    composition.writeUInt16BE(1920, 0);
    composition.writeUInt16BE(1080, 2);
    composition[4] = 0x10;
    composition[7] = 0x80;
    await writeFile(subtitles, Buffer.concat([segment(0x16, composition), segment(0x80, Buffer.alloc(0))]));
    await execFileAsync('ffmpeg', [
        '-v', 'error', '-y', '-i', fileURLToPath(fixture), '-i', subtitles,
        '-map', '0:v:0', '-map', '0:a:0', '-map', '1:s:0', '-vf', 'scale=1920:1080,tinterlace=interleave_top',
        '-c:v', 'libx264', '-flags', '+ilme+ildct', '-x264-params', 'tff=1',
        '-c:a', 'copy', '-c:s', 'copy', '-mpegts_m2ts_mode', '1', '-f', 'mpegts', input
    ]);
    const original = JSON.parse((await execFileAsync('ffprobe', [
        '-v', 'error', '-show_entries', 'stream=codec_name,codec_type,field_order', '-of', 'json', input
    ])).stdout);
    expect(original.streams[0].field_order).toBe('tt');
    expect(original.streams).toContainEqual(expect.objectContaining({
        codec_name: 'hdmv_pgs_subtitle', codec_type: 'subtitle'
    }));

    await page.goto('/');
    await expect(page.locator('#file-picker')).toBeEnabled();
    await page.locator('#output-mode').selectOption('photos');
    await page.locator('#compatibility-mode').check();
    await page.locator('#file-picker').setInputFiles(input);
    await expect(page.getByRole('status')).toContainText('Found 1 clip');
    await expect(page.locator('.thumbnail img')).toBeVisible();
    const thumbnail = testInfo.outputPath('preview.jpg');
    const thumbnailBytes = await page.locator('.thumbnail img').evaluate(async image =>
        Array.from(new Uint8Array(await (await fetch(image.src)).arrayBuffer())));
    await writeFile(thumbnail, Buffer.from(thumbnailBytes));
    const readFrame = async (path, filters) => (await execFileAsync('ffmpeg', [
        '-v', 'error', '-i', path, ...(filters ? ['-vf', filters] : []),
        '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'
    ], { encoding: 'buffer' })).stdout;
    const expectedFrame = await readFrame(input, 'yadif,scale=320:-2');
    const previewFrame = await readFrame(thumbnail);
    expect(previewFrame.length).toBe(expectedFrame.length);
    let difference = 0;
    for (let i = 0; i < previewFrame.length; i++) difference += Math.abs(previewFrame[i] - expectedFrame[i]);
    expect(difference / previewFrame.length).toBeLessThan(20);
    await page.getByRole('checkbox', { name: 'Select interlaced.mts' }).check();
    await page.locator('#convert-button').click();
    await expect(page.getByRole('status')).toContainText('Finished: 1 of 1 clips ready to share.');
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Download' }).click();
    const path = await (await downloadPromise).path();
    await verifyMp4(path);
    const streams = JSON.parse((await execFileAsync('ffprobe', [
        '-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'json', path
    ])).stdout);
    expect(streams.streams.map(stream => stream.codec_type)).toEqual(['video', 'audio']);
    const converted = JSON.parse((await execFileAsync('ffprobe', [
        '-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=field_order,pix_fmt', '-of', 'json', path
    ])).stdout);
    expect(converted.streams[0]).toMatchObject({ field_order: 'progressive', pix_fmt: 'yuv420p' });
    const { stdout } = await execFileAsync('ffmpeg', [
        '-v', 'error', '-i', path, '-frames:v', '1', '-vf', 'scale=1:1',
        '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'
    ], { encoding: 'buffer' });
    expect([...stdout].reduce((sum, value) => sum + value, 0)).toBeGreaterThan(50);
});

test('compatibility mode reports missing disk-backed worker support', async ({ page }) => {
    await page.route('**/js/compatibility-worker.js', async route => {
        const response = await route.fetch();
        const script = (await response.text()).replace(
            "typeof outputHandle.createSyncAccessHandle !== 'function'", 'true'
        );
        await route.fulfill({ response, body: script });
    });
    await page.goto('/');
    await expect(page.locator('#file-picker')).toBeEnabled();
    await page.locator('#output-mode').selectOption('photos');
    await page.locator('#compatibility-mode').check();
    await page.locator('#file-picker').setInputFiles(fileURLToPath(fixture));
    await expect(page.getByRole('status')).toContainText('Found 1 clip');
    await page.getByRole('checkbox', { name: 'Select synthetic.mts' }).check();
    await page.locator('#convert-button').click();
    await expect(page.locator('.clip-status')).toContainText(
        'This browser does not support disk-backed compatibility conversion'
    );
    await expect(page.getByRole('heading', { name: 'Temporary exports' })).toHaveCount(0);
});

test('compatibility mode reports invalid video and removes its temporary output', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#file-picker')).toBeEnabled();
    await page.locator('#output-mode').selectOption('photos');
    await page.locator('#compatibility-mode').check();
    await page.locator('#file-picker').setInputFiles({
        name: 'invalid.mts', mimeType: 'video/mp2t', buffer: Buffer.from('not a transport stream')
    });
    await expect(page.getByRole('status')).toContainText('Found 1 clip');
    await page.getByRole('checkbox', { name: 'Select invalid.mts' }).check();
    await page.locator('#convert-button').click();
    await expect(page.getByRole('status')).toContainText('Finished: 0 of 1 clips ready to share.');
    await expect(page.locator('.clip-status')).toContainText(
        /Failed: Compatibility conversion failed \(FFmpeg exit code -?\d+\):.*Invalid data found when processing input/i
    );
    await expect(page.getByRole('heading', { name: 'Temporary exports' })).toHaveCount(0);
    await page.reload();
    await expect(page.locator('#file-picker')).toBeEnabled();
    await expect(page.getByRole('heading', { name: 'Temporary exports' })).toHaveCount(0);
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
