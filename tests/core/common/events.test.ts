import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Events } from '../../../src/core/common/events.js';

describe('Events', () => {
    test('tells the listeners of a kind in the order they started listening', () => {
        const events = new Events<{ a: [number]; b: [] }>();
        const heard: Array<string> = [];
        events.on('a', n => void heard.push(`first ${n}`));
        events.on('a', n => void heard.push(`second ${n}`));
        events.on('b', () => void heard.push('b'));

        assert.equal(events.emit('a', 1), false);
        assert.deepEqual(heard, ['first 1', 'second 1']);
    });

    test('says whether a listener took over, and still tells the others', () => {
        const events = new Events<{ a: [] }>();
        let told = 0;
        events.on('a', () => true);
        events.on('a', () => {
            told += 1;
        });

        assert.equal(events.emit('a'), true);
        assert.equal(told, 1);
        assert.equal(new Events<{ a: [] }>().emit('a'), false);
    });
});
