"""Local Fun-ASR transcription using the transcribe.cpp GGUF runtime."""

from __future__ import annotations

import io
from pathlib import Path
from threading import Lock

from openjarvis.core.registry import SpeechRegistry
from openjarvis.speech._stubs import SpeechBackend, TranscriptionResult

_SAMPLE_RATE = 16000


@SpeechRegistry.register("fun-asr")
class FunASRBackend(SpeechBackend):
    """Run Fun-ASR-MLT-Nano with the selected local GGUF checkpoint."""

    backend_id = "fun-asr"

    def __init__(self, *, model_path: str) -> None:
        from transcribe_cpp import Model

        self._path = Path(model_path).expanduser()
        self._model_type = Model
        self._session = None
        self._lock = Lock()

    def health(self) -> bool:
        return self._path.is_file()

    def supported_formats(self) -> list[str]:
        return ["wav", "flac", "mp3", "ogg", "webm", "m4a"]

    def transcribe(
        self,
        audio: bytes,
        *,
        format: str = "wav",
        language: str | None = None,
        hotwords: str | None = None,
    ) -> TranscriptionResult:
        import av
        import numpy as np

        resampler = av.AudioResampler(format="flt", layout="mono", rate=_SAMPLE_RATE)
        with av.open(io.BytesIO(audio)) as container:
            frames = [
                output.to_ndarray().reshape(-1)
                for frame in container.decode(audio=0)
                for output in resampler.resample(frame)
            ]
        frames.extend(output.to_ndarray().reshape(-1) for output in resampler.resample(None))
        if not frames:
            return TranscriptionResult(text="", language=language)
        pcm = np.concatenate(frames)
        language = language or "auto"

        with self._lock:
            if self._session is None:
                self._model = self._model_type(self._path)
                self._session = self._model.session()
            result = self._session.run(pcm, language=language, timestamps="none")

        return TranscriptionResult(
            text=result.text.strip(),
            language=result.language or (None if language == "auto" else language),
            duration_seconds=len(pcm) / _SAMPLE_RATE,
        )
