// Voice Find: listens for a command and picks the object to look for.
//
// 1. Listen with the browser's speech recognition, which uses the phone's own
//    microphone. If the browser can't do that, server.py listens instead.
// 2. If the user just named an object ("find my phone"), match it right here.
// 3. Otherwise ("the thing I drink from"), server.py asks Gemini.
//
// Steps 1 and 2 don't need server.py, so they also work on GitHub Pages.

const LISTEN_TIMEOUT_MS = 45000;
const SERVER_TIMEOUT_MS = 40000;
const RECOGNITION_RETRY_MS = 500;
const MAX_NETWORK_RETRIES = 3;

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

// Commands that go back to showing every object.
const SHOW_ALL_COMMANDS = new Set([
    'all', 'all objects', 'everything', 'anything',
    'stop', 'cancel', 'clear', 'reset'
]);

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

const WAKE_PHRASES = [
    ['hey', 'elvis'], ['hey', 'pelvis'], ['hey', 'elves'], ['hey', 'elvish'],
    ['hey', 'ellis'], ['hay', 'elvis'], ['hey', 'tell', 'us'],
    ['hey', 'tell', 'this'], ['hey', 'sell', 'this'], ['hey', 'help', 'us']
];

function getWakePhraseLength(words, start) {
    for (const phrase of WAKE_PHRASES) {
        if (phrase.every((word, index) => words[start + index] === word)) {
            return phrase.length;
        }
    }
    return 0;
}

function getWakeWordCommand(text) {
    const words = String(text ?? '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);

    for (let start = 0; start < words.length; start++) {
        const phraseLength = getWakePhraseLength(words, start);
        if (phraseLength) return words.slice(start + phraseLength).join(' ');
    }
    return null;
}

// Some browsers have speech recognition but can't actually use it. These are
// the errors they give, and the server's microphone is used instead.
const UNAVAILABLE_ERRORS = new Set([
    'service-not-allowed', 'language-not-supported'
]);

const LISTEN_ERROR_MESSAGES = {
    'not-allowed': 'Please allow microphone access, then try again.',
    'audio-capture': "Sorry, I couldn't find a microphone.",
    'network': "The speech service isn't responding. Please check your connection and try again.",
    'timeout': "Sorry, I didn't hear anything. Please try again."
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
        let recognition = null;
        let retryTimer = null;
        let settled = false;
        let networkRetries = 0;

        const finish = (error, transcripts) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            clearTimeout(retryTimer);
            const activeRecognition = recognition;
            recognition = null;
            if (error) {
                if (error.code === 'timeout') activeRecognition?.abort();
                reject(error);
            } else {
                resolve(transcripts);
            }
        };

        const fail = code => {
            const error = new VoiceError(
                LISTEN_ERROR_MESSAGES[code] ||
                "Sorry, I didn't hear anything. Please try again."
            );
            error.code = code;
            finish(error);
        };

        const timer = setTimeout(() => {
            fail('timeout');
        }, LISTEN_TIMEOUT_MS);

        const startRecognition = () => {
            if (settled) return;

            try {
                recognition = new BrowserSpeechRecognition();
            } catch (error) {
                fail(error.name || 'unavailable');
                return;
            }

            const currentRecognition = recognition;
            currentRecognition.lang = 'en-US';
            currentRecognition.maxAlternatives = 3;
            currentRecognition.onresult = event => {
                networkRetries = 0;
                const transcripts = Array.from(event.results)
                    .filter(result => result.isFinal)
                    .flatMap(result =>
                        Array.from(result, alternative => alternative.transcript)
                    );
                if (transcripts.length) finish(null, transcripts);
            };
            currentRecognition.onerror = event => {
                if (event.error === 'network' && networkRetries < MAX_NETWORK_RETRIES) {
                    networkRetries++;
                } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
                    fail(event.error);
                }
            };
            currentRecognition.onend = () => {
                if (recognition === currentRecognition) recognition = null;
                if (!settled) {
                    const delay = networkRetries
                        ? RECOGNITION_RETRY_MS * 2 ** (networkRetries - 1)
                        : RECOGNITION_RETRY_MS;
                    retryTimer = setTimeout(startRecognition, delay);
                }
            };

            try {
                currentRecognition.start();
            } catch (error) {
                fail(error.name || 'unavailable');
            }
        };

        startRecognition();
    });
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
    const heard = removeFillerWords(transcripts[0]);

    if (SHOW_ALL_COMMANDS.has(heard)) {
        setTarget(-1);
        return 'Okay, showing everything.';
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
let wakeWordActive = false;
let wakeHandling = false;
let wakeRecognition = null;
let wakeRestartTimer = null;
let wakeCandidateTimer = null;
let pendingWakeCommand = null;
let wakeNetworkRetries = 0;

function updateVoiceStatus(message) {
    if (typeof setVoiceStatus === 'function') {
        setVoiceStatus(message);
    } else {
        status.textContent = message;
    }
}

function startWakeWordListening() {
    if (wakeWordActive) return;
    if (!BrowserSpeechRecognition) {
        mic_btn.hidden = false;
        updateVoiceStatus('Automatic Voice Find is unavailable here. Use Manual Voice Find.');
        return;
    }

    updateVoiceStatus('');
    wakeWordActive = true;
    mic_btn.hidden = true;
    listenForWakeWord();
}

function stopWakeWordListening() {
    wakeWordActive = false;
    clearTimeout(wakeRestartTimer);
    clearTimeout(wakeCandidateTimer);
    wakeRestartTimer = null;
    wakeCandidateTimer = null;
    pendingWakeCommand = null;
    const recognition = wakeRecognition;
    wakeRecognition = null;
    if (recognition) recognition.abort();
    updateVoiceStatus('');
}

function listenForWakeWord() {
    if (!wakeWordActive || wakeHandling || document.hidden || wakeRecognition) return;

    const recognition = new BrowserSpeechRecognition();
    let resolveRecognitionEnded;
    const recognitionEnded = new Promise(resolve => {
        resolveRecognitionEnded = resolve;
    });
    wakeRecognition = recognition;
    recognition.lang = 'en-US';
    recognition.maxAlternatives = 3;
    recognition.continuous = true;
    recognition.interimResults = true;
    let handled = false;

    const activate = command => {
        if (handled || !wakeWordActive) return;
        handled = true;
        clearTimeout(wakeCandidateTimer);
        wakeCandidateTimer = null;
        pendingWakeCommand = null;
        wakeHandling = true;
        recognition.stop();
        runWakeWordCommand(command, recognitionEnded);
    };

    recognition.onresult = event => {
        wakeNetworkRetries = 0;
        const results = Array.from(event.results);
        const combinedTranscript = results
            .map(result => result[0]?.transcript ?? '')
            .join(' ');
        let command = getWakeWordCommand(combinedTranscript);

        if (command === null) {
            command = results
                .flatMap(result => Array.from(result, alternative => alternative.transcript))
                .map(getWakeWordCommand)
                .find(candidate => candidate !== null) ?? null;
        }
        if (command === null) return;

        pendingWakeCommand = command;
        const lastResult = results[results.length - 1];
        if (command.trim() && lastResult?.isFinal) {
            activate(command);
            return;
        }

        clearTimeout(wakeCandidateTimer);
        wakeCandidateTimer = setTimeout(() => {
            if (pendingWakeCommand !== null) activate(pendingWakeCommand);
        }, 1200);
    };

    recognition.onerror = event => {
        if (wakeRecognition === recognition) wakeRecognition = null;
        if (event.error === 'not-allowed') {
            wakeWordActive = false;
            mic_btn.hidden = true;
            updateVoiceStatus(
                'Microphone access is blocked. Allow it for this site, then restart the camera.'
            );
        } else if (event.error === 'audio-capture') {
            wakeWordActive = false;
            mic_btn.hidden = true;
            updateVoiceStatus('No microphone is available.');
        } else if (
            ['service-not-allowed', 'language-not-supported'].includes(event.error)
        ) {
            wakeWordActive = false;
            mic_btn.hidden = false;
            updateVoiceStatus('Automatic Voice Find is unavailable. Use Manual Voice Find.');
        } else if (event.error === 'network') {
            wakeNetworkRetries++;
            updateVoiceStatus('Speech service connection interrupted; retrying.');
        } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
            updateVoiceStatus(`Voice recognition issue: ${event.error}. Retrying.`);
        }
    };

    recognition.onend = () => {
        resolveRecognitionEnded();
        if (wakeRecognition === recognition) wakeRecognition = null;
        if (wakeWordActive && !wakeHandling && !wakeCandidateTimer) {
            scheduleWakeWordListening();
        }
    };

    try {
        recognition.start();
    } catch (error) {
        resolveRecognitionEnded();
        wakeRecognition = null;
        wakeWordActive = false;
        mic_btn.hidden = false;
        updateVoiceStatus(`Automatic Voice Find could not start: ${error.message}`);
    }
}

function scheduleWakeWordListening(delay) {
    if (!wakeWordActive || wakeHandling || document.hidden) return;
    clearTimeout(wakeRestartTimer);
    const retryDelay = delay ?? Math.min(
        8000,
        RECOGNITION_RETRY_MS * 2 ** Math.min(wakeNetworkRetries, 4)
    );
    wakeRestartTimer = setTimeout(() => {
        wakeRestartTimer = null;
        listenForWakeWord();
    }, retryDelay);
}

async function runWakeWordCommand(command, recognitionEnded) {
    await recognitionEnded;
    if (voiceBusy) {
        wakeHandling = false;
        scheduleWakeWordListening();
        return;
    }

    voiceBusy = true;
    unlockAudio();
    try {
        if (CLASS_NAMES.length === 0) {
            throw new VoiceError("I'm not ready yet. Please try again in a moment.");
        }
        let transcripts;
        if (command.trim()) {
            transcripts = [command];
        } else {
            updateVoiceStatus('Listening for your object.');
            await speakAsync('What should I find?');
            transcripts = await listenForCommand();
        }
        updateVoiceStatus('');
        await speakAsync(await runCommand(transcripts));
    } catch (error) {
        console.error('Wake-word Voice Find error:', error);
        await speakAsync(
            error instanceof VoiceError
                ? error.message
                : "Sorry, I couldn't understand that. Please try again."
        );
    } finally {
        voiceBusy = false;
        wakeHandling = false;
        if (wakeWordActive) updateVoiceStatus('');
        scheduleWakeWordListening();
    }
}

document.addEventListener('visibilitychange', () => {
    if (!wakeWordActive) return;
    if (document.hidden) {
        wakeRecognition?.stop();
    } else {
        scheduleWakeWordListening(100);
    }
});

async function startVoiceFind() {
    if (voiceBusy) return;

    updateVoiceStatus('Listening for your object.');
    voiceBusy = true;
    mic_btn.disabled = true;
    mic_btn.classList.add('listening');
    setButtonLabel(mic_btn, 'Listening...');
    unlockAudio();

    try {
        if (CLASS_NAMES.length === 0) {
            throw new VoiceError("I'm not ready yet. Please try again in a moment.");
        }
        await speakAsync('What should I find?');
        const transcripts = await listenForCommand();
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
    }
}

mic_btn.onclick = startVoiceFind;
mic_btn.hidden = Boolean(BrowserSpeechRecognition);
