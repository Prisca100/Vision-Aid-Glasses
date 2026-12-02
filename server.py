"""Serves the web app and its voice commands.

Run "python server.py", then open http://localhost:8000
"""

from functools import lru_cache
from threading import Lock
from urllib.parse import urlsplit

import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from language_control import (
    CLASS_NAMES,
    MODEL_INFO,
    ROOT,
    LanguageModel,
    LanguageModelError,
    MicrophoneError,
    MissingApiKeyError,
    VoiceTranscriptionError,
    transcribe_voice,
)

# Only these files can be downloaded. Serving the whole folder would also share
# things like .git and .env. The types are listed because Python on Windows can
# get the type of .js files wrong.
PUBLIC_FILES = {
    "index.html": "text/html",
    "index_copy.html": "text/html",
    "script.js": "text/javascript",
    "voiceControls.js": "text/javascript",
    "screenControls.js": "text/javascript",
    "navigation.js": "text/javascript",
    "mapsConfig.js": "text/javascript",
    "model.json": "application/json",
    MODEL_INFO["file"]: "application/octet-stream",
}

LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}

app = FastAPI()
microphone_lock = Lock()


class FindRequest(BaseModel):
    text: str = Field(min_length=1, max_length=300)


@lru_cache(maxsize=1)
def get_language_model() -> LanguageModel:
    return LanguageModel()


def is_local_request(request: Request) -> bool:
    """Check that a request is from this app's own page, open on this computer."""
    origin = request.headers.get("origin")
    return (
        request.client is not None
        and request.client.host in LOCAL_HOSTS
        and request.url.hostname in LOCAL_HOSTS
        and (origin is None or urlsplit(origin).netloc == request.headers.get("host"))
    )


@app.middleware("http")
async def add_headers(request: Request, call_next):
    response = await call_next(request)
    # These two let the browser run the model on several CPU cores.
    response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    response.headers["Cross-Origin-Embedder-Policy"] = "require-corp"
    # Check for changes on each load, so that edits show up after a refresh.
    response.headers["Cache-Control"] = "no-cache"
    return response


@app.post("/find")
def find(body: FindRequest):
    """Work out which object the user is asking for. "text" is null if none."""
    try:
        return {"text": get_language_model().find_target(body.text, CLASS_NAMES)}
    except MissingApiKeyError as exc:
        raise HTTPException(503, str(exc)) from exc
    except LanguageModelError as exc:
        print(exc)
        raise HTTPException(502, "The language model request failed.") from exc


@app.post("/listen")
def listen(request: Request):
    """Transcribe a command using this computer's microphone."""
    # Other devices and websites must not be able to turn the microphone on.
    if not is_local_request(request):
        raise HTTPException(403, "The microphone can only be used on this computer.")
    if not microphone_lock.acquire(blocking=False):
        raise HTTPException(409, "Already listening.")
    try:
        return {"transcript": transcribe_voice()}
    except MicrophoneError as exc:
        print(exc)
        raise HTTPException(503, str(exc)) from exc
    except VoiceTranscriptionError as exc:
        raise HTTPException(422, str(exc)) from exc
    finally:
        microphone_lock.release()


@app.get("/")
def home():
    return public_file("index.html")


@app.get("/{name}")
def public_file(name: str):
    if name not in PUBLIC_FILES:
        raise HTTPException(404)
    return FileResponse(ROOT / name, media_type=PUBLIC_FILES[name])


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8000)
