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
    document: {
        addEventListener: () => {},
        getElementById: () => ({ textContent: 'Manual Voice Find' })
    }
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

test('recognises the wake phrase and preserves the requested object', () => {
    assert.strictEqual(page.getWakeWordCommand('Hey Elvis'), '');
    assert.strictEqual(
        page.getWakeWordCommand('Hey Elvis, find my phone'),
        'find my phone'
    );
    assert.strictEqual(
        page.getWakeWordCommand("Hey Pelvis, where's the remote?"),
        'where s the remote'
    );
    assert.strictEqual(page.getWakeWordCommand('Elvis, find my phone'), null);
});

test('runs a recognized object command and selects its class', async () => {
    let selected = null;
    page.CLASS_NAMES = classes;
    page.CURRENT_TARGET_CLASS = -1;
    page.stream = {};
    page.setTarget = index => { selected = index; };

    const reply = await page.runCommand(['find my cup']);

    assert.strictEqual(selected, classes.indexOf('cup'));
    assert.match(reply, /Looking for cup/);
});

function createClock() {
    let now = 0;
    let nextId = 0;
    const timers = new Map();

    return {
        setTimeout(callback, delay = 0) {
            const id = ++nextId;
            timers.set(id, { callback, at: now + delay });
            return id;
        },
        clearTimeout(id) {
            timers.delete(id);
        },
        advance(ms) {
            const end = now + ms;
            while (true) {
                const next = [...timers.entries()]
                    .filter(([, timer]) => timer.at <= end)
                    .sort((a, b) => a[1].at - b[1].at)[0];
                if (!next) break;
                timers.delete(next[0]);
                now = next[1].at;
                next[1].callback();
            }
            now = end;
        }
    };
}

function createRecognitionPage() {
    const clock = createClock();
    const recognitions = [];
    class FakeRecognition {
        constructor() {
            recognitions.push(this);
        }
        start() {}
        stop() {}
        abort() {}
    }

    const elements = {
        mic: {
            textContent: 'Manual Voice Find',
            classList: { add() {}, remove() {} }
        },
        status: { textContent: '' }
    };
    const context = vm.createContext({
        window: { SpeechRecognition: FakeRecognition },
        document: {
            hidden: false,
            addEventListener() {},
            getElementById: id => elements[id]
        },
        status: elements.status,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        console: { warn() {}, error() {} }
    });
    vm.runInContext(read('voiceControls.js'), context);
    return { context, elements, recognitions, clock };
}

test('wake-word listening restarts after the browser ends a speech session', () => {
    const { context, recognitions, clock } = createRecognitionPage();

    context.startWakeWordListening();
    assert.strictEqual(recognitions.length, 1);
    assert.strictEqual(recognitions[0].continuous, true);
    recognitions[0].onend();
    clock.advance(500);
    assert.strictEqual(recognitions.length, 2);
});

test('waits for the wake-word session to release the microphone before listening for a target', async () => {
    const { context, recognitions, clock } = createRecognitionPage();
    const spoken = [];
    context.voiceBusy = false;
    context.CLASS_NAMES = classes;
    context.unlockAudio = () => {};
    context.speakAsync = async text => spoken.push(text);
    context.listenForCommand = async () => ['phone'];
    context.runCommand = async () => 'Looking for cell phone.';

    context.startWakeWordListening();
    const wakeRecognition = recognitions[0];
    const result = [{ transcript: 'Hey Elvis' }];
    result.isFinal = true;
    wakeRecognition.onresult({ results: [result] });
    clock.advance(1200);
    await Promise.resolve();
    assert.deepStrictEqual(spoken, []);

    wakeRecognition.onend();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepStrictEqual(spoken, [
        'What should I find?',
        'Looking for cell phone.'
    ]);
});

test('keeps a command listening through an empty browser speech session', async () => {
    const { context, recognitions, clock } = createRecognitionPage();

    const command = context.listenInBrowser();
    assert.strictEqual(recognitions.length, 1);
    recognitions[0].onend();
    clock.advance(500);
    assert.strictEqual(recognitions.length, 2);

    const result = [{ transcript: 'cell phone' }];
    result.isFinal = true;
    recognitions[1].onresult({ results: [result] });
    assert.deepStrictEqual(Array.from(await command), ['cell phone']);
});

test('retries temporary speech-service network errors during a command', async () => {
    const { context, recognitions, clock } = createRecognitionPage();
    const command = context.listenInBrowser();

    recognitions[0].onerror({ error: 'network' });
    recognitions[0].onend();
    clock.advance(500);
    assert.strictEqual(recognitions.length, 2);

    const result = [{ transcript: 'cup' }];
    result.isFinal = true;
    recognitions[1].onresult({ results: [result] });
    assert.deepStrictEqual(Array.from(await command), ['cup']);
});

test('reports blocked microphone permission instead of offering a nonfunctional fallback', () => {
    const { context, elements, recognitions } = createRecognitionPage();

    context.startWakeWordListening();
    recognitions[0].onerror({ error: 'not-allowed' });
    recognitions[0].onend();

    assert.strictEqual(elements.mic.hidden, true);
    assert.match(elements.status.textContent, /Microphone access is blocked/);
});
