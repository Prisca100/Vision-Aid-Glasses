"""Run with: python -m pytest"""

import json
import sys
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import server  # noqa: E402
from language_control import (  # noqa: E402
    CLASS_NAMES,
    LanguageModel,
    LanguageModelError,
    MicrophoneError,
    VoiceTranscriptionError,
)


@pytest.fixture(autouse=True)
def no_real_api_key(monkeypatch):
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
    server.get_language_model.cache_clear()


def make_client(client_host="127.0.0.1", base_url="http://localhost:8000"):
    return TestClient(server.app, base_url=base_url, client=(client_host, 50000))


def language_model_replying(reply):
    """A LanguageModel whose Gemini client gives a fixed reply or error."""

    def generate_content(**kwargs):
        if isinstance(reply, Exception):
            raise reply
        return SimpleNamespace(text=reply)

    model = LanguageModel.__new__(LanguageModel)
    model.model = "test"
    model.client = SimpleNamespace(
        models=SimpleNamespace(generate_content=generate_content)
    )
    return model


def test_serves_the_app():
    response = make_client().get("/")
    assert response.status_code == 200
    assert response.headers["cross-origin-embedder-policy"] == "require-corp"

    for name, media_type in server.PUBLIC_FILES.items():
        response = make_client().get(f"/{name}")
        assert response.status_code == 200, name
        assert response.headers["content-type"].startswith(media_type), name


@pytest.mark.parametrize(
    "path",
    ["/server.py", "/.git/config", "/.env", "/..%2fserver.py", "/%2e%2e/server.py"],
)
def test_other_files_are_private(path):
    assert make_client().get(path).status_code == 404


def test_find_returns_the_class(monkeypatch):
    model = language_model_replying('{"target_class": "cup"}')
    monkeypatch.setattr(server, "get_language_model", lambda: model)
    response = make_client().post("/find", json={"text": "something to drink from"})
    assert response.json() == {"text": "cup"}


def test_find_without_an_api_key():
    assert make_client().post("/find", json={"text": "cup"}).status_code == 503


def test_find_when_gemini_is_unreachable(monkeypatch):
    model = language_model_replying(httpx.ConnectError("offline"))
    monkeypatch.setattr(server, "get_language_model", lambda: model)
    assert make_client().post("/find", json={"text": "cup"}).status_code == 502


@pytest.mark.parametrize("text", ["", "x" * 301])
def test_find_rejects_empty_and_very_long_text(text):
    assert make_client().post("/find", json={"text": text}).status_code == 422


@pytest.mark.parametrize(
    "reply, expected",
    [
        ('{"target_class": "cell phone"}', "cell phone"),
        ('{"target_class": "wallet"}', None),  # Not one of the model's classes
        ('{"target_class": null}', None),
        ('{"target_class": ["cup"]}', None),
        ('["cup"]', None),
    ],
)
def test_only_the_models_classes_are_accepted(reply, expected):
    assert language_model_replying(reply).find_target("...", CLASS_NAMES) == expected


@pytest.mark.parametrize("reply", ["", "not json"])
def test_bad_gemini_replies_are_errors(reply):
    with pytest.raises(LanguageModelError):
        language_model_replying(reply).find_target("...", CLASS_NAMES)


def test_listen_on_this_computer(monkeypatch):
    monkeypatch.setattr(server, "transcribe_voice", lambda: "find my cup")
    client = make_client()
    assert client.post("/listen").json() == {"transcript": "find my cup"}
    own_page = {"Origin": "http://localhost:8000"}
    assert client.post("/listen", headers=own_page).status_code == 200


@pytest.mark.parametrize(
    "client_host, base_url, headers",
    [
        ("192.168.1.20", "http://localhost:8000", {}),  # Another device
        ("127.0.0.1", "https://example.com", {}),  # Through a tunnel
        ("127.0.0.1", "http://localhost:8000", {"Origin": "https://example.com"}),
    ],
)
def test_others_cannot_turn_on_the_microphone(
    monkeypatch, client_host, base_url, headers
):
    def fail():
        raise AssertionError("the microphone was turned on")

    monkeypatch.setattr(server, "transcribe_voice", fail)
    response = make_client(client_host, base_url).post("/listen", headers=headers)
    assert response.status_code == 403


@pytest.mark.parametrize(
    "error, status",
    [(VoiceTranscriptionError("silence"), 422), (MicrophoneError("no mic"), 503)],
)
def test_microphone_can_be_used_again_after_an_error(monkeypatch, error, status):
    def fail():
        raise error

    monkeypatch.setattr(server, "transcribe_voice", fail)
    assert make_client().post("/listen").status_code == status
    assert make_client().post("/listen").status_code == status  # Not 409


def test_model_info_is_valid():
    info = json.loads((ROOT / "model.json").read_text(encoding="utf-8"))
    assert (ROOT / info["file"]).is_file()
    assert info["inputSize"] % 32 == 0
    assert len(set(info["classes"])) == len(info["classes"])
