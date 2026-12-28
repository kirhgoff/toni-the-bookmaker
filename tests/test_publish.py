import os
import runpy
from contextlib import ExitStack
from pathlib import Path

import pytest

helper = runpy.run_path(str(Path(__file__).parents[1] / "src/web/publish.py"))


def test_link_failure_cleans_staging_and_allows_retry(tmp_path, monkeypatch):
    shelf = tmp_path / "shelf"
    shelf.mkdir()
    data = tmp_path / "jobs"
    data.mkdir()
    audio = data / "input.mp3"
    audio.write_bytes(b"complete")

    def attempt():
        with ExitStack() as stack, audio.open("rb") as source:
            storage = helper["directory"](stack, data.resolve())
            destination = helper["directory"](stack, shelf.resolve())
            helper["publish"](stack, storage, destination, source, "mp3", ["Unknown Author", "Book"])

    def fail(*args, **kwargs):
        raise OSError("disk full")

    with monkeypatch.context() as patch:
        patch.setattr(os, "link", fail)
        with pytest.raises(OSError, match="disk full"):
            attempt()
    author = shelf / "Unknown Author"
    assert not list(author.iterdir())
    assert audio.read_bytes() == b"complete"
    with pytest.raises(SystemExit):
        attempt()
    assert (author / "Book" / "Book.mp3").read_bytes() == b"complete"
