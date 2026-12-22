import { cp, mkdir } from 'node:fs/promises';
import { build } from 'esbuild';

await mkdir('wwwroot/js/ffmpeg', { recursive: true });
await mkdir('wwwroot/ffmpeg-core', { recursive: true });
await cp('node_modules/@ffmpeg/ffmpeg/dist/esm', 'wwwroot/js/ffmpeg', { recursive: true });
await cp('node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.js', 'wwwroot/ffmpeg-core/ffmpeg-core.js');
await cp('node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.wasm', 'wwwroot/ffmpeg-core/ffmpeg-core.wasm');
await cp('browser/compatibility-worker.js', 'wwwroot/js/compatibility-worker.js');
await build({ entryPoints: ['browser/media.js'], bundle: true, format: 'esm', outfile: 'wwwroot/js/media.js' });
