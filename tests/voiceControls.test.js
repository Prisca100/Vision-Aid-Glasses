// Run with: node --test tests/voiceControls.test.js

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const { classes } = JSON.parse(read('model.json'));

// The app uses plain browser scripts, so run this one with a stand-in page.
const page = vm.createContext({
    window: {},
    document: { getElementById: () => ({ textContent: 'Voice Find' }) }
});
vm.runInContext(read('voiceControls.js'), page);

const find = text => classes[page.getTargetClass(text, classes)] ?? null;

test('every class can be found by its own name', () => {
    for (const name of classes) {
        assert.strictEqual(find(`Can you find the ${name}?`), name);
    }
});

test('every alias refers to a real class', () => {
    const aliases = vm.runInContext('ALIASES', page);
    for (const [alias, name] of Object.entries(aliases)) {
        assert.ok(classes.includes(name), `${alias} -> ${name}`);
        assert.strictEqual(find(alias), name);
    }
});

test('understands ordinary requests', () => {
    const requests = {
        "Where's my phone, please?": 'cell phone',
        "I'm looking for my water bottle": 'bottle',
        'help me find the TV remote': 'remote',
        'bottles': 'bottle',
        'couches': 'couch',
        'wine glasses': 'wine glass',
        'hot dog': 'hot dog',
        'stop sign': 'stop sign'
    };
    for (const [text, expected] of Object.entries(requests)) {
        assert.strictEqual(find(text), expected, text);
    }
});

test('does not mistake part of a name for the object', () => {
    const requests = [
        'find my car keys', 'phone charger', 'my orange wallet', 'dog leash',
        'glasses', 'wallet', 'earbuds', 'ID card', 'constructor', '',
        null, undefined
    ];
    for (const text of requests) {
        assert.strictEqual(find(text), null, String(text));
    }
});

test('ignores capitals and punctuation in class names', () => {
    const custom = ['keys/fob', 'ID card'];
    assert.strictEqual(page.getTargetClass('find my keys fob', custom), 0);
    assert.strictEqual(page.getTargetClass("where's my ID card", custom), 1);
});

test('recognises the commands that show everything', () => {
    const commands = vm.runInContext('SHOW_ALL_COMMANDS', page);
    const phrases = [
        'show all', 'Show me everything', 'show all objects', 'stop',
        'stop looking', 'cancel'
    ];
    for (const text of phrases) {
        assert.ok(commands.has(page.removeFillerWords(text)), text);
    }
    assert.ok(!commands.has(page.removeFillerWords('stop sign')));
});

test('recordings are sent as 16-bit mono WAV files', async () => {
    // The browser has Blob, but the stand-in page doesn't.
    page.Blob = Blob;
    const samples = new Float32Array([0, 0.5, -0.5, 1, -1, 2]);
    const wav = Buffer.from(await page.encodeWav(samples, 48000).arrayBuffer());

    assert.strictEqual(wav.toString('ascii', 0, 4), 'RIFF');
    assert.strictEqual(wav.toString('ascii', 8, 12), 'WAVE');
    assert.strictEqual(wav.readUInt16LE(22), 1);       // Mono
    assert.strictEqual(wav.readUInt32LE(24), 48000);   // Sample rate
    assert.strictEqual(wav.readUInt16LE(34), 16);      // Bits per sample
    assert.strictEqual(wav.readUInt32LE(40), samples.length * 2);
    assert.strictEqual(wav.length, 44 + samples.length * 2);

    const values = Array.from({ length: samples.length }, (_, i) => wav.readInt16LE(44 + i * 2));
    // Loud samples are clipped instead of wrapping around.
    assert.deepStrictEqual(values, [0, 16383, -16383, 32767, -32767, 32767]);
});
