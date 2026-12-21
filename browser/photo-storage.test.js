import assert from 'node:assert/strict';
import test from 'node:test';
import { PhotoStore } from './photo-storage.js';

class MemoryDirectory {
    kind = 'directory';
    entriesMap = new Map();

    async getDirectoryHandle(name, options = {}) {
        if (!this.entriesMap.has(name) && options.create) this.entriesMap.set(name, new MemoryDirectory());
        const entry = this.entriesMap.get(name);
        if (!entry) throw new DOMException('Not found', 'NotFoundError');
        if (entry.kind !== 'directory') throw new DOMException('Wrong type', 'TypeMismatchError');
        return entry;
    }

    async getFileHandle(name, options = {}) {
        if (!this.entriesMap.has(name) && options.create) this.entriesMap.set(name, new MemoryFile(name));
        const entry = this.entriesMap.get(name);
        if (!entry) throw new DOMException('Not found', 'NotFoundError');
        if (entry.kind !== 'file') throw new DOMException('Wrong type', 'TypeMismatchError');
        return entry;
    }

    async *entries() { yield* this.entriesMap.entries(); }

    async removeEntry(name) {
        if (!this.entriesMap.delete(name)) throw new DOMException('Not found', 'NotFoundError');
    }
}

class MemoryFile {
    kind = 'file';
    parts = [];

    constructor(name) { this.name = name; }
    async getFile() { return new File(this.parts, this.name); }
    async createWritable() {
        const parts = [];
        return {
            write: async value => { parts.push(value); },
            close: async () => { this.parts = parts; },
            abort: async () => {}
        };
    }
}

test('completed exports survive a new store instance and can be removed', async () => {
    const root = new MemoryDirectory();
    const storage = { getDirectory: async () => root };
    const store = new PhotoStore(storage);
    const stage = await store.create('clip.mp4');
    const output = await stage.fileHandle.createWritable();
    await output.write(new Uint8Array([1, 2, 3]));
    await output.close();
    await store.complete(stage);

    const recovered = await new PhotoStore(storage).list();
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].name, 'clip.mp4');
    assert.equal(recovered[0].file.size, 3);
    assert.equal(recovered[0].complete, true);
    await store.remove(stage.id);
    assert.deepEqual(await store.list(), []);
});

test('interrupted and empty exports are not presented as finished', async () => {
    const store = new PhotoStore({ getDirectory: async () => newRoot });
    const newRoot = new MemoryDirectory();
    const stage = await store.create('clip.mp4');
    await assert.rejects(store.complete(stage), /empty/);
    assert.deepEqual(await store.list(), [{ id: stage.id, name: 'clip.mp4', complete: false }]);
});

test('storage errors and invalid removal IDs are surfaced', async () => {
    const store = new PhotoStore({ getDirectory: async () => { throw new DOMException('Quota denied', 'QuotaExceededError'); } });
    await assert.rejects(store.create('clip.mp4'), { name: 'QuotaExceededError' });
    await assert.rejects(store.remove('../other'), /Invalid temporary export ID/);
});

test('exports with the same name are kept separately', async () => {
    const root = new MemoryDirectory();
    const store = new PhotoStore({ getDirectory: async () => root });
    const first = await store.create('clip.mp4');
    const second = await store.create('clip.mp4');
    assert.notEqual(first.id, second.id);
    await store.remove(first.id);
    assert.deepEqual(await store.list(), [{ id: second.id, name: 'clip.mp4', complete: false }]);
});
