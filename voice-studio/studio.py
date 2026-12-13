"""Local performance-directed speech studio."""

import argparse
import io
import logging
import math
import re
import threading
import wave
from pathlib import Path
from typing import Literal
from urllib.parse import quote

import numpy as np
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

from audio_library import list_takes, save_take

MODEL = "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice"
WEB = Path(__file__).with_name("web")
AUDIOS = Path(__file__).resolve().parent.parent / "audios"
PRESETS = {
    "Conversational": "Speak as if talking to one person. Use natural phrasing and understated emphasis.",
    "Dramatic": "Build tension with thoughtful pauses, emphasizing key words and letting the final line land.",
    "Comedy": "Use a dry setup and playful delivery. Pause just before the punchline, then land it with comic timing.",
    "Heartfelt": "Speak warmly and sincerely. Leave room for reflection and gently emphasize emotional words.",
    "Whisper": "Use a quiet, intimate, breathy delivery, with restrained volume and clear words.",
    "Energetic": "Use upbeat energy, lively pitch movement, and crisp emphasis without shouting.",
    "Warrior": "Deliver a cinematic motivational speech with a grounded, commanding voice and controlled vocal grit. Vary projection dramatically; never scream continuously.",
}
INTENSITY = {1: "subtle", 2: "gentle", 3: "clear and natural", 4: "strong", 5: "very expressive"}
PACE = {
    "Slow": "Take your time. Leave space between ideas and articulate each phrase.",
    "Natural": "Keep a natural speaking pace.",
    "Fast": "Speak briskly while keeping every word audible.",
}
logger = logging.getLogger(__name__)


class SpeechRequest(BaseModel):
    text: str = Field(min_length=1, max_length=3000)
    title: str = Field(default="", max_length=100)
    speaker: Literal["Ryan", "Aiden", "Vivian", "Serena", "Uncle_Fu", "Sohee", "Dylan", "Eric", "Ono_Anna"] = "Ryan"
    language: Literal["Auto", "English", "Portuguese"] = "Auto"
    style: Literal["Conversational", "Dramatic", "Comedy", "Heartfelt", "Whisper", "Energetic", "Warrior"] = "Conversational"
    pace: Literal["Slow", "Natural", "Fast"] = "Natural"
    intensity: int = Field(default=3, ge=1, le=5, strict=True)
    direction: str = Field(default="", max_length=1200)

    @field_validator("text")
    @classmethod
    def validate_script(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Enter a script before generating speech.")
        return value.strip()


def split_script(text: str, limit: int = 400):
    for paragraph in re.split(r"\n\s*\n", text):
        remaining = " ".join(paragraph.split())
        while len(remaining) > limit:
            window = remaining[:limit + 1]
            sentences = list(re.finditer(r"[.!?…][\"”’']?\s", window))
            boundary = sentences[-1].end() if sentences else window.rfind(" ")
            if boundary <= 0:
                boundary = limit
            yield remaining[:boundary].strip(), 0.16
            remaining = remaining[boundary:].lstrip()
        if remaining:
            yield remaining, 0.32


WARRIOR_BEATS = {
    "quiet": "Speak softly and intimately, with vulnerability, slow deliberate phrasing and a low grounded register.",
    "build": "Build conviction and urgency, with chest resonance and controlled vocal grit.",
    "power": "Project fiercely, almost shouting with controlled intensity, a commanding low register and clear consonants. Do not distort or scream.",
    "resolve": "Deliver a powerful, triumphant conclusion with strong projection and a deliberate final cadence.",
}

def warrior_segments(text: str):
    # Blank lines or single line breaks define independently directed beats.
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if len(lines) == 1:
        lines = re.split(r'(?<=[.!?])\s+', lines[0])
    beats = []
    for index, line in enumerate(lines):
        letters = [c for c in line if c.isalpha()]
        uppercase = len(letters) >= 3 and sum(c.isupper() for c in letters) / len(letters) >= 0.8
        position = index / max(1, len(lines) - 1)
        beat = "power" if uppercase or line.endswith("!") else (
            "quiet" if position < 0.25 else "resolve" if position >= 0.85 else "build"
        )
        for chunk, pause in split_script(line):
            beats.append((chunk, max(pause, 0.48 if beat == "power" else 0.25), beat))
    return beats


def direction_for(request: SpeechRequest, beat: str = "") -> str:
    language = "Use natural Brazilian Portuguese pronunciation." if request.language == "Portuguese" else ""
    custom = request.direction.strip()
    return " ".join(filter(None, [
        PRESETS[request.style],
        f"Keep the emotion {INTENSITY[request.intensity]}.",
        PACE[request.pace],
        WARRIOR_BEATS.get(beat, "") if request.style == "Warrior" else "",
        language,
        f"Additional performance direction (takes priority): {custom}" if custom else "",
    ]))


class SpeechEngine:
    def __init__(self, require_amd: bool):
        self.require_amd = require_amd
        self.model = None
        self.lock = threading.Lock()

    def device(self):
        import torch

        if not torch.cuda.is_available():
            raise RuntimeError("A GPU was not detected. Install GPU-enabled PyTorch and check your driver.")
        if self.require_amd and not torch.version.hip:
            raise RuntimeError("AMD mode requires the ROCm build of PyTorch.")
        return torch.cuda.get_device_name(0)

    def generate(self, request: SpeechRequest, text: str, direction: str):
        import torch
        from qwen_tts import Qwen3TTSModel

        if self.model is None:
            self.device()
            self.model = Qwen3TTSModel.from_pretrained(
                MODEL, device_map="cuda:0", dtype=torch.float16, attn_implementation="eager",
            )
        with torch.inference_mode():
            clips, sample_rate = self.model.generate_custom_voice(
                text=text, language=request.language, speaker=request.speaker, instruct=direction,
            )
        return clips[0], sample_rate


def render_wav(engine: SpeechEngine, request: SpeechRequest) -> bytes:
    output = io.BytesIO()
    segments = warrior_segments(request.text) if request.style == "Warrior" else [
        (text, pause, "") for text, pause in split_script(request.text)
    ]
    with wave.open(output, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        for index, (text, pause, beat) in enumerate(segments):
            samples, rate = engine.generate(request, text, direction_for(request, beat))
            samples = np.asarray(samples).reshape(-1)
            if not samples.size or not np.isfinite(samples).all():
                raise RuntimeError("The speech model returned invalid audio.")
            if index == 0:
                audio.setframerate(rate)
            elif rate != audio.getframerate():
                raise RuntimeError("Sample rate changed between speech segments.")
            audio.writeframesraw((np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes())
            if index < len(segments) - 1:
                audio.writeframesraw(b"\x00\x00" * math.floor(rate * pause))
    return output.getvalue()


def create_app(engine: SpeechEngine, audio_dir: Path = AUDIOS) -> FastAPI:
    app = FastAPI(title="Nexus Voice Studio", docs_url=None, redoc_url=None)
    app.mount("/assets", StaticFiles(directory=WEB), name="assets")

    @app.get("/")
    def index():
        return FileResponse(WEB / "index.html")

    @app.get("/api/status")
    def status():
        try:
            return {"ready": True, "device": engine.device(), "model_loaded": engine.model is not None}
        except (ImportError, RuntimeError, OSError) as error:
            return {"ready": False, "message": str(error)}

    @app.get("/api/takes")
    def takes():
        try:
            return list_takes(audio_dir)
        except OSError as error:
            logger.exception("Could not read the audio folder")
            raise HTTPException(500, "Could not open the audio folder.") from error

    @app.get("/api/takes/{filename}")
    def playback(filename: str):
        if any(character in filename for character in ("/", "\\", ":", "\0")):
            raise HTTPException(404, "Recording not found.")
        path = audio_dir / filename
        if path.suffix.lower() != ".wav" or path.is_symlink() or not path.is_file():
            raise HTTPException(404, "Recording not found.")
        return FileResponse(path, media_type="audio/wav")

    @app.post("/api/speech")
    def speech(request: SpeechRequest):
        if not engine.lock.acquire(blocking=False):
            raise HTTPException(409, "A take is already rendering. Try again when it finishes.")
        try:
            engine.device()
            wav = render_wav(engine, request)
            title = " ".join(request.title.replace("\0", "").split())
            if not title:
                title = " ".join(request.text.replace("\0", "").split()[:9])[:100].rstrip() or "Recording"
            try:
                saved = save_take(audio_dir, title, wav, request.speaker, request.style)
            except OSError as error:
                logger.exception("Could not save WAV")
                raise HTTPException(500, f"Could not save the recording in {audio_dir}. {error}") from error
            return FileResponse(saved, media_type="audio/wav", headers={
                "Cache-Control": "no-store",
                "X-Take-Filename": quote(saved.name),
            })
        except HTTPException:
            raise
        except Exception as error:
            logger.exception("Speech generation failed")
            raise HTTPException(503, f"Speech generation failed. {error}") from error
        finally:
            engine.lock.release()

    from episode_studio import install_episode_routes
    install_episode_routes(app, engine, SpeechRequest, render_wav)
    return app


if __name__ == "__main__":
    import uvicorn

    parser = argparse.ArgumentParser(description="Run Nexus Voice Studio locally.")
    parser.add_argument("--port", type=int, default=8776)
    parser.add_argument("--amd", action="store_true")
    args = parser.parse_args()
    uvicorn.run(create_app(SpeechEngine(require_amd=args.amd)), host="127.0.0.1", port=args.port)
