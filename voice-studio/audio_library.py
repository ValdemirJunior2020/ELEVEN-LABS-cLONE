"""Save titled WAVs and read the local recording library."""

import os
import re
import struct
from datetime import datetime, timezone
from pathlib import Path, PureWindowsPath
from tempfile import NamedTemporaryFile


def wav_chunk(kind: bytes, content: bytes) -> bytes:
    return kind + struct.pack("<I", len(content)) + content + (b"\0" if len(content) % 2 else b"")


def save_take(folder: Path, title: str, wav: bytes, speaker: str, style: str) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "-", title).strip(" .-") or "Recording"
    stem = stem.encode("utf-8")[:180].decode("utf-8", errors="ignore").rstrip(" .-")
    if PureWindowsPath(stem + ".wav").is_reserved():
        stem = "_" + stem
    info = b"INFO" + b"".join(
        wav_chunk(kind, value.encode("utf-8") + b"\0")
        for kind, value in ((b"INAM", title), (b"IART", speaker), (b"IGNR", style))
    )
    metadata = wav_chunk(b"LIST", info)
    temporary = NamedTemporaryFile(dir=folder, suffix=".part", delete=False)
    staged = Path(temporary.name)
    try:
        with temporary:
            temporary.write(b"RIFF" + struct.pack("<I", len(wav) + len(metadata) - 8))
            temporary.write(memoryview(wav)[8:])
            temporary.write(metadata)
        # Publish the complete file atomically. Neither operation replaces a file.
        publish = os.rename if os.name == "nt" else os.link
        number = 1
        while True:
            suffix = f" ({number})" if number > 1 else ""
            target = folder / f"{stem}{suffix}.wav"
            try:
                publish(staged, target)
                return target
            except FileExistsError:
                number += 1
    finally:
        staged.unlink(missing_ok=True)


def read_info(path: Path) -> dict[bytes, str]:
    with path.open("rb") as wav:
        header = wav.read(12)
        if header[:4] != b"RIFF" or header[8:12] != b"WAVE":
            raise ValueError("Unsupported WAV header.")
        while len(header := wav.read(8)) == 8:
            kind, size = struct.unpack("<4sI", header)
            if kind == b"LIST" and 4 <= size <= 4096:
                content = wav.read(size)
                if content[:4] == b"INFO":
                    break
                wav.seek(size % 2, os.SEEK_CUR)
            else:
                wav.seek(size + size % 2, os.SEEK_CUR)
        else:
            return {}

    info = {}
    offset = 4
    while offset + 8 <= len(content):
        kind, size = struct.unpack_from("<4sI", content, offset)
        start = offset + 8
        info[kind] = content[start:start + size].rstrip(b"\0").decode("utf-8", errors="replace")
        offset = start + size + size % 2
    return info


def list_takes(folder: Path) -> list[dict[str, str]]:
    takes = []
    if not folder.exists():
        return takes
    for path in folder.iterdir():
        if path.suffix.lower() != ".wav" or path.is_symlink() or not path.is_file():
            continue
        try:
            info = read_info(path)
            modified = datetime.fromtimestamp(path.stat().st_mtime, timezone.utc)
        except (OSError, ValueError):
            continue
        takes.append({
            "filename": path.name,
            "title": info.get(b"INAM") or path.stem,
            "speaker": info.get(b"IART", ""),
            "style": info.get(b"IGNR", ""),
            "saved_at": modified.isoformat(),
        })
    return sorted(takes, key=lambda take: (take["saved_at"], take["filename"]), reverse=True)
