import assert from 'node:assert/strict';
import test from 'node:test';

test('restored exports share on user action and remain until explicitly removed', async () => {
    const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const originalDocument = globalThis.document;
    const id = '12345678-1234-4234-8234-123456789abc';
    const file = new File(['video'], 'clip.mp4');
    const manifest = new File([JSON.stringify({ name: file.name, complete: true })], 'export.json');
    let removed = false;
    const directory = {
        kind: 'directory',
        getFileHandle: async name => ({ getFile: async () => name === 'export.json' ? manifest : file })
    };
    const root = {
        async *entries() { if (!removed) yield [id, directory]; },
        async removeEntry(name) { assert.equal(name, id); removed = true; }
    };
    const calls = [];
    const shares = [];
    const listeners = {};
    const elements = new Map();
    const element = id => {
        if (!elements.has(id)) elements.set(id, {
            listeners: {},
            addEventListener(name, handler) { this.listeners[name] = handler; },
            removeEventListener(name) { delete this.listeners[name]; }
        });
        return elements.get(id);
    };
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
            storage: { getDirectory: async () => ({ getDirectoryHandle: async () => root }) },
            canShare: data => data.files.length === 1,
            share: data => { shares.push(data); return Promise.resolve(); }
        }
    });
    globalThis.document = {
        getElementById: element,
        addEventListener: (name, handler) => { listeners[name] = handler; },
        removeEventListener() {}
    };

    const app = await import('../wwwroot/js/media.js?share-test');
    try {
        const capabilities = await app.initialize({ invokeMethodAsync: async (...args) => { calls.push(args); } });
        assert.equal(capabilities.canWriteFolder, false);
        const exports = calls.find(call => call[0] === 'SetExports')[1];
        assert.equal(exports[0].name, 'clip.mp4');
        assert.equal(exports[0].complete, true);
        assert.ok(exports[0].url.startsWith('blob:'));

        const selection = { files: [new File(['other'], 'notes.txt')], value: 'selected' };
        await element('file-picker').listeners.change({ target: selection });
        assert.deepEqual(calls.find(call => call[0] === 'SetClips')[1], []);
        assert.equal(selection.value, '');

        listeners.click({ target: { closest: () => ({ dataset: { shareExport: id }, disabled: false }) } });
        assert.equal(shares.length, 1);
        assert.equal(shares[0].files[0].type, 'video/mp4');
        await new Promise(resolve => setImmediate(resolve));
        assert.match(calls.at(-1)[1], /Check Photos or Files/);
        assert.equal(removed, false);

        navigator.share = async () => { throw new DOMException('Canceled', 'AbortError'); };
        listeners.click({ target: { closest: () => ({ dataset: { shareExport: id }, disabled: false }) } });
        await new Promise(resolve => setImmediate(resolve));
        assert.match(calls.at(-1)[1], /Sharing was canceled/);
        assert.equal(removed, false);

        navigator.canShare = () => false;
        listeners.click({ target: { closest: () => ({ dataset: { shareExport: id }, disabled: false }) } });
        await new Promise(resolve => setImmediate(resolve));
        assert.match(calls.at(-1)[1], /Use Download/);
        assert.equal(removed, false);

        await app.removeExport(id);
        assert.equal(removed, true);
        assert.deepEqual(calls.at(-2), ['SetExports', []]);
    } finally {
        app.dispose();
        globalThis.document = originalDocument;
        if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
        else delete globalThis.navigator;
    }
});
