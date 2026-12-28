from pathlib import Path

import numpy as np
import pytest

from toni.tts.pocket import PocketTTSEngine


class StubAudio:
    def numpy(self) -> np.ndarray:
        return np.zeros(4, dtype=np.float32)


class StubModel:
    """Stands in for a Pocket model, with or without the gated voice-cloning weights."""

    def __init__(self, has_voice_cloning: bool = True):
        self.has_voice_cloning = has_voice_cloning
        self.prompts: list[str | Path] = []

    def get_state_for_audio_prompt(self, prompt):
        self.prompts.append(prompt)
        if prompt != "alba" and not self.has_voice_cloning:
            raise ValueError("no voice cloning weights")
        return {}

    def generate_audio(self, state, text):
        return StubAudio()


def engine_with(model: StubModel) -> PocketTTSEngine:
    engine = PocketTTSEngine()
    engine._model = model
    return engine


def test_default_voice_is_catalog_alba_and_needs_no_cloning_weights():
    model = StubModel(has_voice_cloning=False)
    engine_with(model).generate("Hello.")
    assert model.prompts == ["alba"]


def test_uploaded_sample_is_passed_through():
    model = StubModel()
    engine_with(model).generate("Hello.", voice_sample=Path("/voices/me.wav"))
    assert model.prompts == ["/voices/me.wav"]


def test_uploaded_sample_without_cloning_weights_fails_instead_of_using_alba():
    model = StubModel(has_voice_cloning=False)
    with pytest.raises(ValueError, match="cloning"):
        engine_with(model).generate("Hello.", voice_sample=Path("/voices/me.wav"))
    assert model.prompts == ["/voices/me.wav"]
