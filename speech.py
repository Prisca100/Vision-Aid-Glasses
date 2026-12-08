"""Speech for browsers that can't do it themselves, such as the Meta Quest's.

The Quest browser has no speech recognition and no text to speech, so the page
records the headset's microphone and sends the audio here, and asks for the
audio of anything it needs to say.

- Speech to text uses faster-whisper.
- Text to speech uses Piper.

Both run on this computer, so the audio isn't sent anywhere else. The models are
downloaded the first time they're needed: about 140 MB for Whisper and 60 MB
for the Piper voice.
"""

import io
import os
import threading
import wave
from functools import lru_cache

from language_control import ROOT

MODELS_DIR = ROOT / "speech_models"
PIPER_VOICE = os.environ.get("PIPER_VOICE", "en_US-lessac-medium")
WHISPER_MODEL = os.environ.get("WHISPER_MODEL", "base.en")

WHISPER_RATE = 16_000
MAX_AUDIO_SECONDS = 15

# Short commands are easy to mishear without context. This tells Whisper what
# kind of thing it's about to hear, and how to spell LoveQuay.
WHISPER_PROMPT = (
    "Find my phone. Where is the bottle? Take me to LoveQuay. "
    "I'm at Union Station. Stop."
)


class SpeechUnavailableError(RuntimeError):
    """Raised when the speech packages or models can't be loaded."""


class BadAudioError(ValueError):
    """Raised when the uploaded audio isn't a WAV file this module can read."""


class NoSpeechError(RuntimeError):
    """Raised when the audio has no words in it."""


# The models aren't safe to use from two threads at once.
_whisper_lock = threading.Lock()
_piper_lock = threading.Lock()


@lru_cache(maxsize=1)
def _whisper():
    try:
        from faster_whisper import WhisperModel
    except ImportError as exc:
        raise SpeechUnavailableError(
            "Speech to text needs faster-whisper: pip install -r requirements.txt"
        ) from exc
    return WhisperModel(WHISPER_MODEL, device="cpu", compute_type="int8")


@lru_cache(maxsize=1)
def _piper():
    try:
        from piper_tts import PiperVoice
        from piper_tts.download_voices import download_voice
    except ImportError as exc:
        raise SpeechUnavailableError(
            "Text to speech needs Piper: pip install -r requirements.txt"
        ) from exc

    model = MODELS_DIR / f"{PIPER_VOICE}.onnx"
    if not model.exists():
        MODELS_DIR.mkdir(exist_ok=True)
        try:
            download_voice(PIPER_VOICE, MODELS_DIR)
        except OSError as exc:
            raise SpeechUnavailableError(
                f"Could not download the Piper voice {PIPER_VOICE}: {exc}"
            ) from exc
    return PiperVoice.load(model)


def warm_up():
    """Load both models now, so that the first command isn't slow."""
    for load in (_whisper, _piper):
        try:
            load()
        except Exception as exc:  # The server still runs without speech.
            print(f"Speech is unavailable: {exc}")


@lru_cache(maxsize=64)
def synthesize(text: str) -> bytes:
    """Return the spoken text as a WAV file."""
    voice = _piper()
    buffer = io.BytesIO()
    with _piper_lock, wave.open(buffer, "wb") as wav_file:
        voice.synthesize_wav(text, wav_file)
    return buffer.getvalue()


def read_wav(data: bytes):
    """Return a mono 16-bit WAV file as 16 kHz float samples for Whisper."""
    import numpy as np

    try:
        with wave.open(io.BytesIO(data), "rb") as wav_file:
            rate = wav_file.getframerate()
            channels = wav_file.getnchannels()
            width = wav_file.getsampwidth()
            frames = wav_file.readframes(wav_file.getnframes())
    except (wave.Error, EOFError) as exc:
        raise BadAudioError(f"Not a WAV file: {exc}") from exc

    if width != 2 or not 8_000 <= rate <= 96_000:
        raise BadAudioError("Expected 16-bit audio at 8 to 96 kHz.")

    samples = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768
    samples = samples.reshape(-1, channels).mean(axis=1)
    if len(samples) > rate * MAX_AUDIO_SECONDS:
        raise BadAudioError(f"Recordings can be up to {MAX_AUDIO_SECONDS} seconds.")

    if rate != WHISPER_RATE:
        count = round(len(samples) * WHISPER_RATE / rate)
        positions = np.linspace(0, len(samples) - 1, count)
        samples = np.interp(positions, np.arange(len(samples)), samples)
    return samples.astype(np.float32)


def transcribe(data: bytes) -> str:
    """Return the words spoken in a WAV file."""
    samples = read_wav(data)
    model = _whisper()
    with _whisper_lock:
        segments, _ = model.transcribe(
            samples,
            language="en",
            beam_size=5,
            vad_filter=True,
            condition_on_previous_text=False,
            initial_prompt=WHISPER_PROMPT,
        )
        text = " ".join(segment.text.strip() for segment in segments).strip()

    if not text:
        raise NoSpeechError("No speech was found in the recording.")
    print(f"Heard: {text}")
    return text
