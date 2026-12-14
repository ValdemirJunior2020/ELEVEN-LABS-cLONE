"""Batch episode export, using the same local GPU speech engine as single takes."""
import json
import os
import re
import tempfile
import wave
from pathlib import Path
from typing import Literal
from pydantic import BaseModel, Field
from fastapi import HTTPException

CATALOG = Path(__file__).with_name("episodes.json")
CHARACTER_PRESETS = json.loads(Path(__file__).with_name("character_presets.json").read_text(encoding="utf-8"))
DEFAULT_GAME = Path.home() / "Downloads" / "projetos" / "Games" / "My-Dream-Home"

class Line(BaseModel):
    character: Literal["Olivia", "Sophie", "Victoria", "Camille"]
    text: str = Field(min_length=1, max_length=3000)
    style: Literal["Conversational", "Dramatic", "Comedy", "Heartfelt", "Whisper", "Energetic"] = "Conversational"
    intensity: int = Field(default=3, ge=1, le=5)

class Episode(BaseModel):
    number: int = Field(ge=1, le=999)
    title: str = Field(min_length=1, max_length=100)
    lines: list[Line] = Field(min_length=1, max_length=100)

class Batch(BaseModel):
    episodes: list[Episode] = Field(min_length=1, max_length=10)
    game_path: str = Field(max_length=1024)

def valid_wav(path):
    try:
        with wave.open(str(path), "rb") as wav:
            return wav.getnframes() > 0
    except (OSError, EOFError, wave.Error):
        return False

def install_episode_routes(app, engine, SpeechRequest, render_wav):
    @app.get("/api/episodes")
    def catalog():
        return {"episodes": json.loads(CATALOG.read_text(encoding="utf-8")), "game_path": str(DEFAULT_GAME)}

    @app.get("/api/character-presets")
    def character_presets():
        return CHARACTER_PRESETS

    @app.get("/api/victoria/episodes")
    def victoria_episodes():
        return {"episodes": json.loads(Path(__file__).with_name("victoria_episodes.json").read_text(encoding="utf-8")), "game_path": str(DEFAULT_GAME)}

    @app.post("/api/episodes/render")
    def render(batch: Batch):
        root = Path(batch.game_path).expanduser().resolve()
        if not (root / "project.godot").is_file():
            raise HTTPException(400, "Choose the My Dream Home folder containing project.godot.")
        if not engine.lock.acquire(blocking=False):
            raise HTTPException(409, "Another recording is rendering.")
        results = []
        try:
            engine.device()
            for episode in batch.episodes:
                characters = {line.character for line in episode.lines}
                is_victoria = characters <= {"Victoria", "Camille"}
                if not is_victoria and not characters <= {"Olivia", "Sophie"}:
                    raise ValueError("Do not mix character pairs in one episode.")
                folder = (root / "audio" / "victoria" / "episodes" if is_victoria else root / "audio" / "conversations") / f"episode_{episode.number:02d}"
                folder.mkdir(parents=True, exist_ok=True)
                for i, line in enumerate(episode.lines, 1):
                    target = folder / f"{i:02d}_{line.character.lower()}.wav"
                    if target.exists():
                        if not valid_wav(target):
                            raise RuntimeError(f"Existing invalid WAV: {target}. Move it aside before retrying.")
                        results.append({"file": str(target), "status": "skipped"})
                        continue
                    settings = dict(CHARACTER_PRESETS[line.character])
                    if not is_victoria:
                        settings["style"] = line.style
                        settings["intensity"] = line.intensity
                        settings["direction"] = "Natural funny best-friend dialogue, no narrator or spoken stage directions."
                    request = SpeechRequest(text=line.text, **settings)
                    audio = render_wav(engine, request)
                    with tempfile.NamedTemporaryFile(dir=folder, suffix=".part", delete=False) as temp:
                        temp.write(audio)
                        staged = Path(temp.name)
                    try:
                        if os.name == "nt":
                            os.rename(staged, target)
                        else:
                            os.link(staged, target)
                    finally:
                        staged.unlink(missing_ok=True)
                    results.append({"file": str(target), "status": "generated"})
                manifest = folder / "episode.json"
                if not manifest.exists():
                    manifest.write_text(episode.model_dump_json(indent=2), encoding="utf-8")
            return {"files": results}
        except Exception as exc:
            raise HTTPException(503, f"{exc}. Completed WAV files are preserved; retry skips them.") from exc
        finally:
            engine.lock.release()

    @app.post("/api/garden/render")
    def render_garden(batch: GardenBatch):
        return render_voice_pack(batch, "garden_voices.json")

    @app.post("/api/cooking/render")
    def render_cooking(batch: GardenBatch):
        return render_voice_pack(batch, "cooking_voices.json")

    @app.get("/api/victoria")
    def victoria_catalog():
        return {"lines": json.loads(Path(__file__).with_name("victoria_voices.json").read_text(encoding="utf-8"))}

    @app.post("/api/victoria/render")
    def render_victoria(batch: VictoriaBatch):
        return render_voice_pack(batch, "victoria_voices.json", victoria=True)

    def render_voice_pack(batch: GardenBatch, filename: str, victoria: bool = False):
        root = Path(batch.game_path).expanduser().resolve()
        if not (root / "project.godot").is_file():
            raise HTTPException(400, "Choose the game folder containing project.godot.")
        if not engine.lock.acquire(blocking=False):
            raise HTTPException(409, "Another recording is rendering.")
        results = []
        try:
            engine.device()
            lines = json.loads(Path(__file__).with_name(filename).read_text(encoding="utf-8"))
            if victoria:
                lines = [line for line in lines if line["id"] in batch.ids]
            for line in lines:
                folder = root / "audio" / "victoria" / line["category"] if victoria else root / "audio" / "olivia"
                folder.mkdir(parents=True, exist_ok=True)
                target = folder / (line["id"] + ".wav")
                if target.exists():
                    if not valid_wav(target):
                        raise RuntimeError(f"Invalid existing WAV: {target}")
                    results.append({"file": str(target), "status": "skipped"})
                    continue
                request = SpeechRequest(text=line["text"], speaker="Vivian" if victoria else "Sohee", language="English",
                    style=line.get("style", "Comedy") if victoria else "Comedy", intensity=3, pace="Natural",
                    direction="Victoria: poised, warm, elegant, confident, dry wit, natural English delivery, subtle pauses, no exaggerated accent, no narrator." if victoria else "Warm playful Olivia, subtle comedic timing, natural conversational delivery. No narrator.")
                audio = render_wav(engine, request)
                with tempfile.NamedTemporaryFile(dir=folder, suffix=".part", delete=False) as temp:
                    temp.write(audio)
                    staged = Path(temp.name)
                try:
                    if not valid_wav(staged):
                        raise RuntimeError("Generated WAV is invalid")
                    if os.name == "nt":
                        os.rename(staged, target)
                    else:
                        os.link(staged, target)
                finally:
                    staged.unlink(missing_ok=True)
                results.append({"file": str(target), "status": "generated"})
            return {"files": results}
        except Exception as exc:
            raise HTTPException(503, f"{exc}. Completed WAV files are preserved; retry skips them.") from exc
        finally:
            engine.lock.release()

class GardenBatch(BaseModel):
    game_path: str = Field(max_length=1024)

class VictoriaBatch(GardenBatch):
    ids: list[str] = Field(min_length=1, max_length=10)
