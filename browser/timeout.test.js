import assert from 'node:assert/strict';
import test from 'node:test';
import { withTimeout } from './timeout.js';

test('returns completed work and does not cancel it', async () => {
    let canceled = false;
    const result = await withTimeout(Promise.resolve('ready'), 10, 'timed out', () => { canceled = true; });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(result, 'ready');
    assert.equal(canceled, false);
});

test('cancels work that never finishes', async () => {
    let canceled = false;
    await assert.rejects(
        withTimeout(new Promise(() => {}), 10, 'preview timed out', () => { canceled = true; }),
        /preview timed out/
    );
    assert.equal(canceled, true);
});

test('preserves operation errors without canceling', async () => {
    let canceled = false;
    await assert.rejects(
        withTimeout(Promise.reject(new Error('decode failed')), 10, 'timed out', () => { canceled = true; }),
        /decode failed/
    );
    assert.equal(canceled, false);
});
