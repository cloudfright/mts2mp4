import createFFmpegCore from '../ffmpeg-core/ffmpeg-core.js';

function attachOutputFile(fs, handle) {
    // Replace the in-memory file's operations with seekable browser-storage operations.
    fs.writeFile('/output.mp4', new Uint8Array());
    const node = fs.lookupPath('/output.mp4').node;
    const originalNodeOps = node.node_ops;
    node.node_ops = {
        ...originalNodeOps,
        getattr(file) {
            return { ...originalNodeOps.getattr(file), size: handle.getSize() };
        },
        setattr(file, attributes) {
            if (attributes.size !== undefined) handle.truncate(attributes.size);
            const { size, ...otherAttributes } = attributes;
            originalNodeOps.setattr(file, otherAttributes);
        }
    };
    node.stream_ops = {
        llseek(stream, offset, whence) {
            const position = offset + (whence === 1 ? stream.position : whence === 2 ? handle.getSize() : 0);
            if (position < 0) throw new fs.ErrnoError(28);
            return position;
        },
        read(stream, buffer, offset, length, position) {
            return handle.read(buffer.subarray(offset, offset + length), { at: position });
        },
        write(stream, buffer, offset, length, position) {
            let written = 0;
            while (written < length) {
                const count = handle.write(buffer.subarray(offset + written, offset + length), { at: position + written });
                if (!count) throw new Error('Could not write temporary export');
                written += count;
            }
            return written;
        }
    };
}

self.onmessage = async ({ data: { file, outputHandle } }) => {
    let access;
    try {
        if (typeof outputHandle.createSyncAccessHandle !== 'function') {
            throw new Error('This browser does not support disk-backed compatibility conversion');
        }
        access = await outputHandle.createSyncAccessHandle();
        const coreURL = new URL('../ffmpeg-core/ffmpeg-core.js', import.meta.url).href;
        const wasmURL = new URL('../ffmpeg-core/ffmpeg-core.wasm', import.meta.url).href;
        const ffmpeg = await createFFmpegCore({
            mainScriptUrlOrBlob: `${coreURL}#${btoa(JSON.stringify({ wasmURL }))}`
        });
        const messages = [];
        ffmpeg.setLogger(({ type, message }) => {
            if (type === 'stderr' && message.trim() && !message.trimStart().startsWith('frame=')) {
                messages.push(message);
                if (messages.length > 10) messages.shift();
            }
        });
        ffmpeg.setProgress(({ progress }) => self.postMessage({ type: 'progress', progress }));
        ffmpeg.FS.mkdir('/input');
        ffmpeg.FS.mount(ffmpeg.FS.filesystems.WORKERFS, { blobs: [{ name: 'input.mts', data: file }] }, '/input');
        attachOutputFile(ffmpeg.FS, access);
        ffmpeg.exec(
            '-i', '/input/input.mts',
            '-map', '0:v', '-map', '0:a?',
            '-vf', 'yadif=mode=send_frame:parity=auto:deint=all',
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-ac', '2',
            '-movflags', '+faststart',
            '-y', '/output.mp4'
        );
        if (ffmpeg.ret !== 0) {
            const detail = messages.join(' ').slice(-4000) || 'FFmpeg returned no diagnostic output';
            throw new Error(`Compatibility conversion failed (FFmpeg exit code ${ffmpeg.ret}): ${detail}`);
        }
        access.flush();
        access.close();
        access = undefined;
        self.postMessage({ type: 'complete' });
    } catch (error) {
        try {
            access?.close();
        } catch (closeError) {
            error = new AggregateError([error, closeError], `Conversion failed and the temporary file could not be closed: ${error}`);
        }
        self.postMessage({
            type: 'error',
            name: error instanceof Error ? error.name : 'Error',
            message: error instanceof Error ? error.message : String(error)
        });
    }
};
