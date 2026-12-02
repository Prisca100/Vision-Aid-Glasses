// Voice Find: listens for a command and picks the object to look for.
//
// 1. Listen with the browser's speech recognition, which uses the phone's own
//    microphone. If the browser can't do that, server.py listens instead.
// 2. If the user just named an object ("find my phone"), match it right here.
// 3. Otherwise ("the thing I drink from"), server.py asks Gemini.
//
// Steps 1 and 2 don't need server.py, so they also work on GitHub Pages.

const LISTEN_TIMEOUT_MS = 10000;
const SERVER_TIMEOUT_MS = 40000;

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

async function startVoiceFind() {
    if (voiceBusy) return;

    voiceBusy = true;
    mic_btn.disabled = true;
    mic_btn.classList.add('listening');
    setButtonLabel(mic_btn, 'Listening...');
    unlockAudio();

    try {
        if (CLASS_NAMES.length === 0) {
            throw new VoiceError("I'm not ready yet. Please try again in a moment.");
        }
        await speakAsync('Watchu looking for?');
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
