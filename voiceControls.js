// Voice Find: listens for a command and picks the object to look for.
//
// 1. Listen with the browser's speech recognition, which uses the phone's own
//    microphone. Browsers without it, like the Meta Quest's, record the
//    microphone here and server.py transcribes the recording. If that isn't
//    possible either, server.py listens with the computer's microphone.
// 2. If the user just named an object ("find my phone"), match it right here.
// 3. Otherwise ("the thing I drink from"), server.py asks Gemini.
//
// Typed commands skip step 1.
//
// Step 2, and step 1 in browsers with speech recognition, don't need server.py,
// so they also work on GitHub Pages.

const LISTEN_TIMEOUT_MS = 10000;
const SERVER_TIMEOUT_MS = 40000;
const WAKE_WORD_PATTERN = /\bhey[\s,]+elvis\b/i;
const WAKE_RESTART_DELAY_MS = 400;
const WAKE_INTERIM_GRACE_MS = 650;
const WAKE_COMMAND_GRACE_MS = 900;

// Recording stops once the user has been quiet this long after speaking. If it
// never hears anything louder than the background, it stops after
// WAIT_FOR_SPEECH_MS and lets the speech model decide.
const END_OF_SPEECH_MS = 900;
const WAIT_FOR_SPEECH_MS = 5000;
const MAX_RECORDING_MS = 10000;

// Loudness (RMS) that counts as speech. A Quest 3S microphone measured about
// 0.002 in a quiet room.
const SPEECH_LEVEL = 0.008;

// Other names for the model's classes. Only add names that always mean the same
// object. Gemini handles anything less clear.
const ALIASES = {
    'phone': 'cell phone',
    'mobile': 'cell phone',
    'mobile phone': 'cell phone',
    'cellphone': 'cell phone',
    'smartphone': 'cell phone',
    'iphone': 'cell phone',
    'tv remote': 'remote',
    'remote control': 'remote',
    'television': 'tv',
    'sofa': 'couch',
    'table': 'dining table',
    'plant': 'potted plant',
    'fridge': 'refrigerator',
    'hair dryer': 'hair drier',
    'hairdryer': 'hair drier',
    'mug': 'cup',
    'water bottle': 'bottle',
    'purse': 'handbag',
    'bike': 'bicycle',
    'motorbike': 'motorcycle',
    'plane': 'airplane',
    'doughnut': 'donut',
    'ball': 'sports ball',
    'computer mouse': 'mouse',
    'people': 'person',
    'knives': 'knife'
};

// Words that can surround an object's name without changing its meaning.
const FILLER_WORDS = new Set((
    'a am an any are at can could do find for get give have help hey hi i ' +
    'im is it know locate look looking m me my need okay ok our please ' +
    'search see show some that the there to us want we where wheres will ' +
    'would you your s'
).split(' '));

// Commands that stop looking and clear the target.
const STOP_FINDING_COMMANDS = new Set([
    'stop', 'cancel', 'clear', 'reset'
]);

// Commands that go back to showing every object.
const SHOW_ALL_COMMANDS = new Set([
    'all', 'all objects', 'everything', 'anything',
    'stop', 'cancel', 'clear', 'reset'
]);

// Extracts a wake-word match ("Hey Elvis" or "Hey Elvis, find my phone").
// Returns null if the wake word wasn't spoken, or { command } with any
// trailing command text.
function parseWakeWordTranscript(text) {
    const raw = String(text ?? '');
    const match = WAKE_WORD_PATTERN.exec(raw);
    if (!match) return null;
    const command = raw
        .slice(match.index + match[0].length)
        .replace(/^[\s,.:;!?-]+/, '')
        .trim();
    return { command };
}

// "Where's my phone, please?" -> "phone"
function removeFillerWords(text) {
    return String(text ?? '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(word => word && !FILLER_WORDS.has(word))
        .join(' ');
}

// Returns the class index for a spoken name, or -1 if there isn't one.
//
// The whole name must match. Looking for class names inside the sentence would
// turn "find my car keys" into a search for cars.
function getTargetClass(text, classNames) {
    const name = removeFillerWords(text);
    // Also try the singular: "bottles" -> "bottle", "couches" -> "couch".
    const candidates = [
        name,
        name.replace(/s$/, ''),
        name.replace(/(s|x|z|ch|sh)es$/, '$1')
    ];

    for (const candidate of candidates) {
        const target = removeFillerWords(
            Object.hasOwn(ALIASES, candidate) ? ALIASES[candidate] : candidate
        );
        const index = classNames.findIndex(
            className => removeFillerWords(className) === target
        );
        if (index !== -1) return index;
    }
    return -1;
}

// An error whose message can be read out to the user.
class VoiceError extends Error {}


// ---------- Listening ----------

const BrowserSpeechRecognition =
    window.SpeechRecognition || window.webkitSpeechRecognition;

// Some browsers have speech recognition but can't actually use it. These are
// the errors they give, and the server's microphone is used instead.
const UNAVAILABLE_ERRORS = new Set([
    'network', 'service-not-allowed', 'language-not-supported'
]);

const LISTEN_ERROR_MESSAGES = {
    'not-allowed': 'Please allow microphone access, then try again.',
    'audio-capture': "Sorry, I couldn't find a microphone."
};

// Returns what the user might have said, most likely first.
async function listenForCommand() {
    if (BrowserSpeechRecognition) {
        try {
            return await listenInBrowser();
        } catch (error) {
            if (!UNAVAILABLE_ERRORS.has(error.code)) throw error;
            console.warn('Browser speech recognition is unavailable:', error.code);
        }
    }

    if (navigator.mediaDevices) {
        try {
            return [await recordAndTranscribe()];
        } catch (error) {
            if (error instanceof VoiceError) throw error;
            // There's no server, or it can't transcribe.
            console.warn('Could not transcribe a recording:', error);
        }
    }

    try {
        return [(await postToServer('./listen')).transcript];
    } catch (error) {
        console.error('Server microphone error:', error);
        if (error.status === 422) {
            throw new VoiceError("Sorry, I didn't hear anything. Please try again.");
        }
        throw new VoiceError("Sorry, voice commands aren't available in this browser.");
    }
}

function listenInBrowser() {
    return new Promise((resolve, reject) => {
        const recognition = new BrowserSpeechRecognition();
        recognition.lang = 'en-US';
        recognition.maxAlternatives = 3;

        const fail = (code) => {
            clearTimeout(timer);
            const error = new VoiceError(
                LISTEN_ERROR_MESSAGES[code] ||
                "Sorry, I didn't hear anything. Please try again."
            );
            error.code = code;
            reject(error);
        };

        // If the browser never reports a result or an error, give up.
        const timer = setTimeout(() => {
            fail('timeout');
            recognition.abort();
        }, LISTEN_TIMEOUT_MS);

        recognition.onresult = (event) => {
            clearTimeout(timer);
            resolve(Array.from(event.results[0], result => result.transcript));
        };
        recognition.onerror = (event) => fail(event.error);
        // This also runs after a result or an error. By then the promise is
        // already settled, so it has no effect.
        recognition.onend = () => fail('no-speech');

        recognition.start();
    });
}

// Records one command with this device's microphone, and has server.py turn it
// into text.
async function recordAndTranscribe() {
    const samples = await recordCommand();
    const response = await fetch('./transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'audio/wav' },
        body: encodeWav(samples.data, samples.rate),
        signal: AbortSignal.timeout(SERVER_TIMEOUT_MS)
    });

    if (response.status === 422) {
        throw new VoiceError("Sorry, I didn't catch that. Please try again.");
    }
    if (!response.ok) {
        throw new Error(`./transcribe failed with status ${response.status}`);
    }
    return (await response.json()).transcript;
}

// Records from the microphone until the user stops talking. Returns the samples
// and their sample rate.
async function recordCommand() {
    let micStream;
    try {
        micStream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        });
    } catch (error) {
        throw new VoiceError(
            error.name === 'NotAllowedError'
                ? LISTEN_ERROR_MESSAGES['not-allowed']
                : LISTEN_ERROR_MESSAGES['audio-capture']
        );
    }

    const audio = getAudioContext();
    const source = audio.createMediaStreamSource(micStream);
    // ScriptProcessorNode is old, but unlike an AudioWorklet it needs no
    // separate file, and every browser this app runs in still has it.
    const processor = audio.createScriptProcessor(2048, 1, 1);
    const silence = audio.createGain();
    silence.gain.value = 0; // It only runs while connected to the speakers.
    source.connect(processor);
    processor.connect(silence);
    silence.connect(audio.destination);

    document.dispatchEvent(new CustomEvent('vision-aid:voice', { detail: 'listening' }));

    try {
        return await new Promise((resolve, reject) => {
            const chunks = [];
            const started = performance.now();

            let noise = null;      // Background loudness
            let speechAt = null;   // When the user started talking
            let quietSince = null;

            // The audio isn't processed at all if the device has stopped its
            // audio, as a Quest does when it isn't being worn.
            setTimeout(() => {
                reject(new VoiceError("Sorry, I couldn't use the microphone. Please try again."));
            }, MAX_RECORDING_MS + 2000);

            processor.onaudioprocess = (event) => {
                const input = event.inputBuffer.getChannelData(0);
                chunks.push(new Float32Array(input));

                let sum = 0;
                for (const value of input) sum += value * value;
                const level = Math.sqrt(sum / input.length);
                const now = performance.now();

                // Follow the background level: down at once, up slowly so that
                // speech doesn't count as background. Clearly louder is speech.
                if (noise === null || level < noise) {
                    noise = level;
                } else {
                    noise += (level - noise) * 0.01;
                }
                const loud = level > Math.max(SPEECH_LEVEL, noise * 4);

                if (loud) {
                    if (speechAt === null) speechAt = now;
                    quietSince = null;
                } else if (speechAt !== null && quietSince === null) {
                    quietSince = now;
                }

                const finished =
                    (quietSince !== null && now - quietSince > END_OF_SPEECH_MS) ||
                    (speechAt === null && now - started > WAIT_FOR_SPEECH_MS) ||
                    now - started > MAX_RECORDING_MS;

                if (finished) {
                    resolve({ data: joinChunks(chunks), rate: audio.sampleRate });
                }
            };
        });
    } finally {
        processor.onaudioprocess = null;
        source.disconnect();
        processor.disconnect();
        silence.disconnect();
        micStream.getTracks().forEach(track => track.stop());
        document.dispatchEvent(new CustomEvent('vision-aid:voice', { detail: 'thinking' }));
    }
}

function joinChunks(chunks) {
    const joined = new Float32Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
        joined.set(chunk, offset);
        offset += chunk.length;
    }
    return joined;
}

// Makes a mono 16-bit WAV file. server.py resamples it for the speech model.
function encodeWav(samples, rate) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const writeText = (offset, text) => {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    };

    writeText(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    writeText(8, 'WAVE');
    writeText(12, 'fmt ');
    view.setUint32(16, 16, true);       // Size of this section
    view.setUint16(20, 1, true);        // PCM
    view.setUint16(22, 1, true);        // Mono
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true); // Bytes per second
    view.setUint16(32, 2, true);        // Bytes per sample
    view.setUint16(34, 16, true);       // Bits per sample
    writeText(36, 'data');
    view.setUint32(40, samples.length * 2, true);

    for (let i = 0; i < samples.length; i++) {
        const value = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(44 + i * 2, value * 0x7fff, true);
    }
    return new Blob([buffer], { type: 'audio/wav' });
}

async function postToServer(path, body = {}) {
    const response = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(SERVER_TIMEOUT_MS)
    });

    if (!response.ok) {
        const error = new Error(`${path} failed with status ${response.status}`);
        error.status = response.status;
        throw error;
    }
    return response.json();
}


// ---------- Acting on the command ----------

// Carries out a command and returns the reply to read out.
async function runCommand(transcripts) {
    // "Take me to the nearest grocery store" (navigation.js, if the page has it)
    if (typeof handleNavigationCommand === 'function') {
        const reply = await handleNavigationCommand(transcripts);
        if (reply) return reply;
    }

    const heard = removeFillerWords(transcripts[0]);

    if (SHOW_ALL_COMMANDS.has(heard)) {
        setTarget(-1);
        return STOP_FINDING_COMMANDS.has(heard)
            ? 'Okay, stopped looking.'
            : 'Okay, cleared target.';
    }

    let target = transcripts
        .map(text => getTargetClass(text, CLASS_NAMES))
        .find(index => index !== -1) ?? -1;

    if (target === -1) {
        try {
            const { text } = await postToServer('./find', { text: transcripts[0] });
            target = CLASS_NAMES.indexOf(text);
        } catch (error) {
            // There's no server or API key, so only object names will work.
            console.warn('Could not ask Gemini:', error);
        }
    }

    if (target === -1) {
        let reply = `Sorry, I can't look for ${heard || 'that'}.`;
        if (CURRENT_TARGET_CLASS !== -1) {
            reply += ` I'm still looking for ${CLASS_NAMES[CURRENT_TARGET_CLASS]}.`;
        }
        return reply;
    }

    setTarget(target);
    return `Looking for ${CLASS_NAMES[target]}.` +
        (stream ? '' : ' Start the camera to begin.');
}

const mic_btn = document.getElementById('mic');
const MIC_LABEL = mic_btn.textContent.trim();

let wakeRecognition = null;
let wakeRestartTimer = null;
let wakeInterimTimer = null;
let wakeWordActive = false;
let wakeWordBlocked = false;

function isWakeWordListening() {
    return wakeWordActive;
}

function stopWakeWordListening() {
    clearTimeout(wakeRestartTimer);
    wakeRestartTimer = null;
    clearTimeout(wakeInterimTimer);
    wakeInterimTimer = null;
    wakeWordActive = false;

    if (wakeRecognition) {
        wakeRecognition.onresult = null;
        wakeRecognition.onerror = null;
        wakeRecognition.onend = null;
        try {
            wakeRecognition.abort();
        } catch (error) {
            console.warn('Could not stop wake-word listener:', error);
        }
        wakeRecognition = null;
    }
}

function scheduleWakeWordRestart(delayMs = WAKE_RESTART_DELAY_MS) {
    clearTimeout(wakeRestartTimer);
    if (!BrowserSpeechRecognition || wakeWordBlocked || voiceBusy) return;
    wakeRestartTimer = setTimeout(() => {
        wakeRestartTimer = null;
        startWakeWordListening();
    }, delayMs);
}

function findWakeMatch(result) {
    for (let j = 0; j < result.length; j++) {
        const match = parseWakeWordTranscript(result[j].transcript);
        if (match) return match;
    }
    return null;
}

function startWakeWordListening(resetBlocked = false) {
    if (resetBlocked) wakeWordBlocked = false;
    if (!BrowserSpeechRecognition || wakeWordBlocked || voiceBusy || wakeRecognition) {
        return;
    }

    const recognition = new BrowserSpeechRecognition();
    recognition.lang = 'en-US';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 3;

    wakeRecognition = recognition;
    wakeWordActive = true;
    if (typeof showStatus === 'function') showStatus();

    recognition.onresult = (event) => {
        if (voiceBusy || wakeRecognition !== recognition) return;
        const startIdx = event.resultIndex || 0;
        for (let i = startIdx; i < event.results.length; i++) {
            const result = event.results[i];
            const match = findWakeMatch(result);
            if (!match) continue;

            clearTimeout(wakeInterimTimer);
            wakeInterimTimer = null;

            if (match.command) {
                if (result.isFinal) {
                    handleWakeWordCommand(match.command);
                    return;
                }
                wakeInterimTimer = setTimeout(() => {
                    wakeInterimTimer = null;
                    if (!voiceBusy) handleWakeWordCommand(match.command);
                }, WAKE_COMMAND_GRACE_MS);
            } else if (result.isFinal) {
                startVoiceFind();
                return;
            } else {
                wakeInterimTimer = setTimeout(() => {
                    wakeInterimTimer = null;
                    if (!voiceBusy) startVoiceFind();
                }, WAKE_INTERIM_GRACE_MS);
            }
        }
    };

    recognition.onerror = (event) => {
        if (
            event.error === 'not-allowed' ||
            event.error === 'audio-capture' ||
            UNAVAILABLE_ERRORS.has(event.error)
        ) {
            wakeWordBlocked = true;
            stopWakeWordListening();
            if (typeof showStatus === 'function') showStatus();
        }
    };

    recognition.onend = () => {
        if (wakeRecognition === recognition) {
            wakeRecognition = null;
            wakeWordActive = false;
            scheduleWakeWordRestart();
        }
    };

    try {
        recognition.start();
    } catch (error) {
        console.warn('Could not start wake-word listener:', error);
        wakeRecognition = null;
        wakeWordActive = false;
        if (typeof showStatus === 'function') showStatus();
    }
}

// Runs one command. getTranscripts returns what the user said or typed.
async function handleCommand(label, getTranscripts) {
    if (voiceBusy) return;

    stopWakeWordListening();
    voiceBusy = true;
    mic_btn.disabled = true;
    mic_btn.classList.add('listening');
    setButtonLabel(mic_btn, label);
    unlockAudio();

    try {
        if (CLASS_NAMES.length === 0) {
            throw new VoiceError("I'm not ready yet. Please try again in a moment.");
        }
        const transcripts = await getTranscripts();
        document.dispatchEvent(new CustomEvent('vision-aid:heard', { detail: transcripts[0] }));
        await speakAsync(await runCommand(transcripts));
    } catch (error) {
        console.error('Voice command error:', error);
        await speakAsync(
            error instanceof VoiceError
                ? error.message
                : "Sorry, I couldn't understand your command. Please try again."
        );
    } finally {
        voiceBusy = false;
        mic_btn.disabled = false;
        mic_btn.classList.remove('listening');
        setButtonLabel(mic_btn, MIC_LABEL);
        document.dispatchEvent(new CustomEvent('vision-aid:voice', { detail: 'idle' }));
        startWakeWordListening();
    }
}

function startVoiceFind() {
    return handleCommand('Listening...', async () => {
        await speakAsync('Watchu looking for?');
        return listenForCommand();
    });
}

// "Hey Elvis, find my phone": the command was already heard with the wake word.
function handleWakeWordCommand(command) {
    return handleCommand('Listening...', async () => [command]);
}

// For the keyboards: "bottle", "find my phone", "show everything".
function runTypedCommand(text) {
    text = String(text ?? '').trim();
    if (!text) return Promise.resolve();
    return handleCommand('Finding...', async () => [text]);
}

mic_btn.onclick = () => {
    wakeWordBlocked = false;
    startVoiceFind();
};

startWakeWordListening();
