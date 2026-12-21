const ROOT_NAME = 'avchd-prototype-exports-v1';
const MANIFEST_NAME = 'export.json';
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validateId(id) {
    if (!ID_PATTERN.test(id)) throw new Error('Invalid temporary export ID');
}

function validateName(name) {
    if (typeof name !== 'string' || !name || name.includes('/') || name.includes('\\') || name === MANIFEST_NAME) {
        throw new Error('Invalid output file name');
    }
}

async function writeManifest(directory, data) {
    const handle = await directory.getFileHandle(MANIFEST_NAME, { create: true });
    const writable = await handle.createWritable();
    try {
        await writable.write(JSON.stringify(data));
        await writable.close();
    } catch (error) {
        try { await writable.abort(); } catch (abortError) { console.error('Could not abort export metadata:', abortError); }
        throw error;
    }
}

export class PhotoStore {
    constructor(storage = globalThis.navigator?.storage) {
        this.storage = storage;
    }

    get supported() {
        return typeof this.storage?.getDirectory === 'function';
    }

    async root(create) {
        if (!this.supported) throw new Error('This browser does not support temporary file storage');
        const origin = await this.storage.getDirectory();
        try {
            return await origin.getDirectoryHandle(ROOT_NAME, { create });
        } catch (error) {
            if (!create && error.name === 'NotFoundError') return null;
            throw error;
        }
    }

    async create(name) {
        validateName(name);
        const root = await this.root(true);
        const id = crypto.randomUUID();
        const directory = await root.getDirectoryHandle(id, { create: true });
        try {
            await writeManifest(directory, { name, complete: false });
            const fileHandle = await directory.getFileHandle(name, { create: true });
            return { id, name, directory, fileHandle };
        } catch (error) {
            try { await root.removeEntry(id, { recursive: true }); }
            catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Could not create or clean up temporary export'); }
            throw error;
        }
    }

    async complete(stage) {
        const file = await stage.fileHandle.getFile();
        if (!file.size) throw new Error('The generated MP4 is empty');
        await writeManifest(stage.directory, { name: stage.name, complete: true });
        return { id: stage.id, name: stage.name, complete: true, file };
    }

    async list() {
        const root = await this.root(false);
        if (!root) return [];
        const exports = [];
        for await (const [id, directory] of root.entries()) {
            validateId(id);
            if (directory.kind !== 'directory') throw new Error('Unexpected temporary export entry');
            let manifest;
            try {
                const handle = await directory.getFileHandle(MANIFEST_NAME);
                manifest = JSON.parse(await (await handle.getFile()).text());
            } catch (error) {
                if (error.name !== 'NotFoundError') throw error;
                exports.push({ id, name: 'Incomplete conversion', complete: false });
                continue;
            }
            validateName(manifest.name);
            if (typeof manifest.complete !== 'boolean') throw new Error('Invalid temporary export metadata');
            if (!manifest.complete) {
                exports.push({ id, name: manifest.name, complete: false });
                continue;
            }
            const handle = await directory.getFileHandle(manifest.name);
            const file = await handle.getFile();
            if (!file.size) throw new Error(`Temporary export ${manifest.name} is empty`);
            exports.push({ id, name: manifest.name, complete: true, file });
        }
        return exports;
    }

    async remove(id) {
        validateId(id);
        const root = await this.root(false);
        if (!root) throw new Error('Temporary export was not found');
        await root.removeEntry(id, { recursive: true });
    }
}
