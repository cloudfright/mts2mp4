import { BlobSource, Conversion, Input, MPEG_TS, Mp4OutputFormat, Output, StreamTarget, VideoSampleSink } from 'mediabunny';
import { FFmpeg } from '@ffmpeg/ffmpeg';
import { registerAc3Decoder } from '@mediabunny/ac3';
import { registerAacEncoder } from '@mediabunny/aac-encoder';
import { PhotoStore } from './photo-storage.js';
import { withTimeout } from './timeout.js';

let dotnet;
let files = [];
let folderPicker;
let filePicker;
let convertButton;
let previewDecoder;
let previewDecoderPromise;
let previewUrls = [];
let scanningInProgress = false;
let photoCodecsRegistered = false;
const photoStore = new PhotoStore();
const stagedExports = new Map();

function registerPhotoCodecs() {
    if (photoCodecsRegistered) return;
    registerAc3Decoder();
    registerAacEncoder();
    photoCodecsRegistered = true;
}

function addStagedExport(record) {
    let file;
    let url = null;
    if (record.complete) {
        file = record.file.type === 'video/mp4'
            ? record.file
            : new File([record.file], record.name, { type: 'video/mp4', lastModified: record.file.lastModified });
        url = URL.createObjectURL(file);
    }
    const previous = stagedExports.get(record.id);
    if (previous?.url) URL.revokeObjectURL(previous.url);
    stagedExports.set(record.id, { ...record, file, url });
}

async function publishStagedExports() {
    await dotnet.invokeMethodAsync('SetExports', [...stagedExports.values()].map(item => ({
        id: item.id, name: item.name, complete: item.complete, size: item.file?.size ?? 0, url: item.url
    })));
}

async function notifyStatus(message) {
    await dotnet.invokeMethodAsync('SetStatus', message);
}

function shareStagedExport(event) {
    const button = event.target?.closest?.('[data-share-export]');
    if (!button || button.disabled) return;
    const item = stagedExports.get(button.dataset.shareExport);
    if (!item?.file) {
        void notifyStatus('Temporary export is unavailable.').catch(console.error);
        return;
    }
    const data = { files: [item.file] };
    try {
        if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function' || !navigator.canShare(data)) {
            void notifyStatus('This browser cannot share that video. Use Download and save it from Files instead.').catch(console.error);
            return;
        }
        navigator.share(data).then(
            () => notifyStatus('Share sheet closed. Check Photos or Files before removing the temporary copy.'),
            error => notifyStatus(error.name === 'AbortError'
                ? 'Sharing was canceled. The temporary copy is still available.'
                : `Could not share video: ${errorText(error)}. Try Download instead.`)
        ).catch(console.error);
    } catch (error) {
        void notifyStatus(`Could not share video: ${errorText(error)}. Try Download instead.`).catch(console.error);
    }
}

function handleExportAction(event) {
    const button = event.target?.closest?.('[data-download-all]');
    if (!button) {
        shareStagedExport(event);
        return;
    }
    if (button.disabled) return;
    const exports = [...stagedExports.values()].filter(item => item.complete && item.url);
    if (!exports.length) {
        void notifyStatus('No completed temporary exports are available to download.').catch(console.error);
        return;
    }
    let requested = 0;
    try {
        for (const item of exports) {
            const link = document.createElement('a');
            link.href = item.url;
            link.download = item.name;
            document.body.append(link);
            try {
                link.click();
                requested++;
            } finally {
                link.remove();
            }
        }
        void notifyStatus(`Requested ${requested} downloads. Allow multiple downloads if prompted and check the files before removing temporary copies.`).catch(console.error);
    } catch (error) {
        void notifyStatus(`Could not request all downloads after ${requested} of ${exports.length}: ${errorText(error)}`).catch(console.error);
    }
}

function resetPreviewDecoder() {
    const decoder = previewDecoder;
    previewDecoder = undefined;
    previewDecoderPromise = undefined;
    decoder?.terminate();
}

async function getPreviewDecoder() {
    if (!previewDecoderPromise) {
        previewDecoder = new FFmpeg();
        previewDecoderPromise = previewDecoder.load({
            classWorkerURL: new URL('./ffmpeg/worker.js', import.meta.url).href,
            coreURL: new URL('../ffmpeg-core/ffmpeg-core.js', import.meta.url).href,
            wasmURL: new URL('../ffmpeg-core/ffmpeg-core.wasm', import.meta.url).href
        }).then(() => previewDecoder);
    }
    return previewDecoderPromise;
}

async function decodeSoftwareThumbnail(file) {
    const decoder = await getPreviewDecoder();
    const bytes = new Uint8Array(await file.slice(0, 8 * 1024 * 1024).arrayBuffer());
    await decoder.writeFile('preview-input.mts', bytes);
    let outputCreated = false;
    try {
        const code = await decoder.exec([
            '-i', 'preview-input.mts', '-map', '0:v:0',
            '-vf', 'yadif,scale=320:-2', '-frames:v', '1', 'preview-output.jpg'
        ], 30000);
        if (code !== 0) throw new Error('Software decoder could not extract a frame from the first 8 MB');
        outputCreated = true;
        const data = await decoder.readFile('preview-output.jpg');
        const url = URL.createObjectURL(new Blob([data], { type: 'image/jpeg' }));
        previewUrls.push(url);
        return url;
    } finally {
        await decoder.deleteFile('preview-input.mts');
        if (outputCreated) await decoder.deleteFile('preview-output.jpg');
    }
}

async function softwareThumbnail(file) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await withTimeout(
                decodeSoftwareThumbnail(file), 30000, 'Software preview timed out', resetPreviewDecoder
            );
        } catch (error) {
            resetPreviewDecoder();
            if (attempt === 0 && errorText(error).includes('memory access out of bounds')) continue;
            throw error;
        }
    }
}

function compatibilityConversion(file, outputHandle, onProgress) {
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL('./compatibility-worker.js', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }) => {
            if (data.type === 'progress') {
                onProgress(data.progress);
            } else if (data.type === 'complete') {
                worker.terminate();
                resolve();
            } else if (data.type === 'error') {
                worker.terminate();
                const error = new Error(data.message);
                error.name = data.name;
                reject(error);
            }
        };
        worker.onerror = event => {
            worker.terminate();
            reject(new Error(`Compatibility worker failed: ${event.message}`));
        };
        try {
            worker.postMessage({ file, outputHandle });
        } catch (error) {
            worker.terminate();
            reject(error);
        }
    });
}

function mediaInput(file) {
    return new Input({ source: new BlobSource(file), formats: [MPEG_TS] });
}

function errorText(error) {
    return error instanceof Error ? error.message : String(error);
}

async function browserThumbnail(file) {
    const input = mediaInput(file);
    try {
        const decode = async () => {
            const track = await input.getPrimaryVideoTrack();
            if (!track) throw new Error('No supported video track found');
            if (!await track.canDecode()) throw new Error('Video codec is not supported by this browser');
            const sample = await new VideoSampleSink(track).getSample(await track.getFirstTimestamp());
            if (!sample) throw new Error('No preview frame found');
            try {
                const canvas = document.createElement('canvas');
                canvas.width = 320;
                canvas.height = Math.max(1, Math.round(320 * sample.displayHeight / sample.displayWidth));
                sample.draw(canvas.getContext('2d'), 0, 0, canvas.width, canvas.height);
                return canvas.toDataURL('image/jpeg', 0.75);
            } finally {
                sample.close();
            }
        };
        return await withTimeout(decode(), 15000, 'Browser preview timed out', () => input.dispose());
    } finally {
        input.dispose();
    }
}

async function loadFolder(event) {
    if (scanningInProgress) {
        event.target.value = '';
        await dotnet.invokeMethodAsync('SetStatus', 'Please wait for the current previews to finish before choosing another folder.');
        return;
    }
    scanningInProgress = true;
    try {
        files = [];
        await dotnet.invokeMethodAsync('BeginScanning');
        await new Promise(resolve => setTimeout(resolve, 0));
        const compatibility = document.getElementById('compatibility-mode').checked
            && document.getElementById('output-mode').value === 'photos';
        for (const url of previewUrls) URL.revokeObjectURL(url);
        previewUrls = [];
        files = Array.from(event.target.files).filter(file => /\.(mts|m2ts)$/i.test(file.name))
            .sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name));
        await dotnet.invokeMethodAsync('SetClips', files.map((file, id) => ({
            id, name: file.name, path: file.webkitRelativePath || file.name, size: file.size, status: 'Generating preview...'
        })));
        await dotnet.invokeMethodAsync('SetScanning', true, 'Generating previews. You can select clips now; conversion will be available when previews are complete.');
        for (const [id, file] of files.entries()) {
            let thumbnail = null;
            let status = 'Ready';
            try {
                thumbnail = compatibility ? await softwareThumbnail(file) : await browserThumbnail(file);
            } catch (error) {
                if (compatibility) {
                    status = `Preview unavailable: ${errorText(error)}`;
                } else {
                    try {
                        await dotnet.invokeMethodAsync('UpdateClip', id, null, 'Trying software preview...');
                        thumbnail = await softwareThumbnail(file);
                    } catch (fallbackError) {
                        status = `Preview unavailable: ${errorText(error)}; software fallback: ${errorText(fallbackError)}`;
                    }
                }
            }
            await dotnet.invokeMethodAsync('UpdatePreview', id, thumbnail, status, id + 1);
        }
        await dotnet.invokeMethodAsync('SetScanning', false, files.length ? `Found ${files.length} clips.` : 'No .MTS or .M2TS files found in that folder.');
    } catch (error) {
        await dotnet.invokeMethodAsync('SetScanning', false, `Preview generation stopped: ${errorText(error)}`);
    } finally {
        event.target.value = '';
        scanningInProgress = false;
    }
}

async function convertSelected() {
    const ids = [...document.querySelectorAll('[data-clip-id]:checked')].map(element => Number(element.dataset.clipId));
    if (!ids.length) return;
    const mode = document.getElementById('output-mode').value;
    const compatibility = mode === 'photos' && document.getElementById('compatibility-mode').checked;
    let directory;
    if (mode === 'folder') {
        if (!window.showDirectoryPicker) {
            await dotnet.invokeMethodAsync('SetBusy', false, 'Folder saving is unavailable in this browser. Choose Photos / Files instead.');
            return;
        }
        try {
            directory = await window.showDirectoryPicker({ mode: 'readwrite' });
        } catch (error) {
            const status = error.name === 'AbortError'
                ? 'Output folder selection was canceled or blocked. Choose Photos / Files if no picker appeared.'
                : `Could not choose output folder: ${errorText(error)}`;
            await dotnet.invokeMethodAsync('SetBusy', false, status);
            return;
        }
    } else if (mode === 'photos') {
        if (!photoStore.supported) {
            await dotnet.invokeMethodAsync('SetBusy', false, 'This browser does not support the temporary storage needed for Photos / Files.');
            return;
        }
        if (!compatibility) {
            try {
                registerPhotoCodecs();
            } catch (error) {
                await dotnet.invokeMethodAsync('SetBusy', false, `Could not initialize Photos audio codecs: ${errorText(error)}`);
                return;
            }
        }
    } else {
        await dotnet.invokeMethodAsync('SetBusy', false, 'Choose a supported output method.');
        return;
    }
    await dotnet.invokeMethodAsync('SetBusy', true, `Converting ${ids.length} selected clips...`);
    resetPreviewDecoder();
    let completed = 0;
    let stopReason = '';
    try {
        for (const id of ids) {
            const file = files[id];
            const outputName = file.name.replace(/\.(mts|m2ts)$/i, '.mp4');
            let input;
            let writable;
            let output;
            let stage;
            let stageComplete = false;
            let outputCreated = false;
            try {
                await dotnet.invokeMethodAsync('UpdateClip', id, null, 'Preparing...');
                let handle;
                if (mode === 'folder') {
                    try {
                        await directory.getFileHandle(outputName);
                        throw new Error(`${outputName} already exists; skipped to prevent overwriting`);
                    } catch (error) {
                        if (error.name !== 'NotFoundError') throw error;
                    }
                    handle = await directory.getFileHandle(outputName, { create: true });
                    outputCreated = true;
                } else {
                    stage = await photoStore.create(outputName);
                    handle = stage.fileHandle;
                }
                let lastPercent = -1;
                let progressUpdate = Promise.resolve();
                const onProgress = progress => {
                    if (!Number.isFinite(progress)) return;
                    const percent = Math.floor(Math.max(0, Math.min(1, progress)) * 20) * 5;
                    if (percent !== lastPercent) {
                        lastPercent = percent;
                        progressUpdate = progressUpdate.then(() => dotnet.invokeMethodAsync('UpdateClip', id, null, `Converting... ${percent}%`)).catch(console.error);
                    }
                };
                if (compatibility) {
                    await compatibilityConversion(file, handle, onProgress);
                } else {
                    input = mediaInput(file);
                    writable = await handle.createWritable();
                    output = new Output({ format: new Mp4OutputFormat(), target: new StreamTarget(writable, { chunked: true }) });
                    const conversion = await Conversion.init(mode === 'photos'
                        ? { input, output, video: { codec: 'avc' }, audio: { codec: 'aac', numberOfChannels: 2 } }
                        : { input, output });
                    if (!conversion.isValid || conversion.discardedTracks.length) {
                        const reasons = conversion.discardedTracks.map(item => `${item.track.type}: ${item.reason}`).join(', ');
                        throw new Error(`Cannot preserve all recognized tracks${reasons ? ` (${reasons})` : ''}`);
                    }
                    if (mode === 'photos' && !conversion.utilizedTracks.some(track => track.type === 'video')) {
                        throw new Error('No supported video track was found');
                    }
                    conversion.onProgress = onProgress;
                    await conversion.execute();
                }
                await progressUpdate;
                writable = null;
                if (stage) {
                    const record = await photoStore.complete(stage);
                    stageComplete = true;
                    addStagedExport(record);
                    await publishStagedExports();
                }
                completed++;
                await dotnet.invokeMethodAsync('UpdateClip', id, null,
                    stage ? `Ready to share: ${outputName}` : `Saved ${outputName}`);
            } catch (error) {
                if (output && output.state !== 'canceled' && output.state !== 'finalized') {
                    try { await output.cancel(); } catch (abortError) { console.error('Could not cancel output:', abortError); }
                } else if (writable && !output) {
                    try { await writable.abort(); } catch (abortError) { console.error('Could not abort output:', abortError); }
                }
                let note = '';
                if (stage && !stageComplete) {
                    try { await photoStore.remove(stage.id); }
                    catch (cleanupError) { note = ` Could not remove temporary data: ${errorText(cleanupError)}.`; }
                } else if (stageComplete) {
                    note = ' The completed temporary export remains available after refreshing.';
                } else if (outputCreated) {
                    note = ` An empty or incomplete ${outputName} may remain in the output folder.`;
                }
                await dotnet.invokeMethodAsync('UpdateClip', id, null, `Failed: ${errorText(error)}.${note}`);
                if (error.name === 'QuotaExceededError') {
                    stopReason = ' Temporary storage is full; remove temporary copies and try again.';
                    break;
                }
            } finally {
                input?.dispose();
            }
        }
    } finally {
        const result = mode === 'photos' ? 'ready to share' : 'saved';
        await dotnet.invokeMethodAsync('SetBusy', false, `Finished: ${completed} of ${ids.length} clips ${result}. See each clip for details.${stopReason}`);
    }
}

export async function initialize(reference) {
    dotnet = reference;
    folderPicker = document.getElementById('folder-picker');
    filePicker = document.getElementById('file-picker');
    convertButton = document.getElementById('convert-button');
    folderPicker.addEventListener('change', loadFolder);
    filePicker.addEventListener('change', loadFolder);
    convertButton.addEventListener('click', convertSelected);
    document.addEventListener('click', handleExportAction);
    if (photoStore.supported) {
        try {
            for (const record of await photoStore.list()) addStagedExport(record);
            await publishStagedExports();
        } catch (error) {
            await notifyStatus(`Could not restore temporary exports: ${errorText(error)}`);
        }
    }
    return { canWriteFolder: typeof globalThis.window?.showDirectoryPicker === 'function' };
}

export async function removeExport(id) {
    const item = stagedExports.get(id);
    if (!item) throw new Error('Temporary export was not found');
    await photoStore.remove(id);
    if (item.url) URL.revokeObjectURL(item.url);
    stagedExports.delete(id);
    await publishStagedExports();
    await notifyStatus('Temporary copy removed. Check Photos or Files for your saved video.');
}

export async function removeAllExports() {
    let removed = 0;
    const failures = [];
    for (const [id, item] of stagedExports) {
        try {
            await photoStore.remove(id);
            if (item.url) URL.revokeObjectURL(item.url);
            stagedExports.delete(id);
            removed++;
        } catch (error) {
            failures.push(`${item.name}: ${errorText(error)}`);
        }
    }
    await publishStagedExports();
    if (failures.length) {
        throw new Error(`Removed ${removed} temporary copies; ${failures.length} could not be removed: ${failures.join('; ')}`);
    }
    await notifyStatus(`Removed ${removed} temporary copies. Check Photos or Files for your saved videos.`);
}

export function dispose() {
    folderPicker?.removeEventListener('change', loadFolder);
    filePicker?.removeEventListener('change', loadFolder);
    convertButton?.removeEventListener('click', convertSelected);
    document.removeEventListener('click', handleExportAction);
    files = [];
    for (const url of previewUrls) URL.revokeObjectURL(url);
    previewUrls = [];
    for (const item of stagedExports.values()) if (item.url) URL.revokeObjectURL(item.url);
    stagedExports.clear();
    resetPreviewDecoder();
}
