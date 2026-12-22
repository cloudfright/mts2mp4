import assert from 'node:assert/strict';
import test from 'node:test';
import { initialize, dispose } from '../wwwroot/js/media.js';

test('starts scanning before inspecting the selected files', async () => {
    const originalDocument = globalThis.document;
    const listeners = {};
    const events = [];
    const element = { addEventListener: (name, handler) => { listeners[name] = handler; }, removeEventListener() {} };
    globalThis.document = { getElementById: () => element, addEventListener() {}, removeEventListener() {} };

    try {
        await initialize({ invokeMethodAsync: async name => { events.push(name); } });
        const target = {
            get files() { events.push('read files'); return []; },
            value: 'selected'
        };
        await listeners.change({ target });
        assert.ok(events.indexOf('BeginScanning') < events.indexOf('read files'));
        assert.ok(events.indexOf('read files') < events.indexOf('SetClips'));
        assert.equal(target.value, '');
    } finally {
        dispose();
        globalThis.document = originalDocument;
    }
});

test('a stuck software decoder is terminated and later clips continue', async () => {
    const originalDocument = globalThis.document;
    const originalWorker = globalThis.Worker;
    const originalSetTimeout = globalThis.setTimeout;
    const listeners = {};
    const calls = [];
    const workers = [];
    const element = { addEventListener: (name, handler) => { listeners[name] = handler; }, removeEventListener() {} };

    globalThis.document = { getElementById: () => element, addEventListener() {}, removeEventListener() {} };
    globalThis.setTimeout = (callback, milliseconds, ...args) =>
        originalSetTimeout(callback, milliseconds === 30000 ? 20 : milliseconds, ...args);
    globalThis.Worker = class {
        constructor() { workers.push(this); }
        postMessage({ id, type }) {
            if (type === 'EXEC' && this === workers[0]) return;
            const data = type === 'EXEC' ? 0 : type === 'READ_FILE' ? new Uint8Array([1, 2, 3]) : true;
            queueMicrotask(() => this.onmessage({ data: { id, type, data } }));
        }
        terminate() { this.terminated = true; }
    };

    try {
        await initialize({ invokeMethodAsync: async (...args) => { calls.push(args); } });
        const files = [new File(['bad'], 'one.MTS'), new File(['bad'], 'two.MTS')];
        for (const file of files) Object.defineProperty(file, 'webkitRelativePath', { value: file.name });
        await listeners.change({ target: { files, value: 'selected' } });

        const previews = calls.filter(call => call[0] === 'UpdatePreview');
        assert.equal(previews.length, 2);
        assert.match(previews[0][3], /Software preview timed out/);
        assert.equal(previews[1][3], 'Ready');
        assert.equal(previews[1][4], 2);
        assert.equal(workers[0].terminated, true);
        assert.ok(workers.length >= 2);
        assert.deepEqual(calls.at(-1), ['SetScanning', false, 'Found 2 clips.']);
    } finally {
        dispose();
        globalThis.document = originalDocument;
        globalThis.Worker = originalWorker;
        globalThis.setTimeout = originalSetTimeout;
    }
});
