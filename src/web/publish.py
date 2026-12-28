"""Publish one final render using descriptor-relative POSIX operations."""

import fcntl
import json
import os
import re
import shutil
import stat
import sys
import unicodedata
from contextlib import ExitStack
from pathlib import Path
from uuid import uuid4


def reply(status=200, **body):
    print(json.dumps({"status": status, "body": body}))
    sys.exit()


def conflict():
    reply(409, error="Book already exists or publication has changed. Check the shelf.")


def component(value):
    if isinstance(value, str):
        name = unicodedata.normalize("NFC", value.strip())
        if (
            name
            and not name.startswith(".")
            and not name.endswith(".")
            and not re.search(r'[/\\:*?"<>|]', name)
            and not any(unicodedata.category(c).startswith("C") for c in name)
            and len(name.encode()) <= 180
        ):
            return name
    reply(400, error="Use a plain title and optional author without path or control characters.")


def directory(stack, path, parent=None, *, ancestors=None):
    # Never resolve a symlink, even if an ancestor changes during the copy.
    for part in Path(path).parts:
        if part == "..":
            raise ValueError()
        parent = os.open(part, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY, dir_fd=parent)
        stack.callback(os.close, parent)
        if ancestors is not None:
            info = os.fstat(parent)
            ancestors.append((info.st_dev, info.st_ino))
    return parent


def regular(stack, parent, name):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    stream = stack.enter_context(os.fdopen(fd, "rb"))
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or not info.st_size or info.st_nlink != 1:
        raise ValueError()
    return stream


def render(stack, jobs, library, library_fd, job_id):
    job = json.load(regular(stack, jobs, job_id + ".json"))
    if not isinstance(job, dict) or job.get("state") != "succeeded" or job.get("id") != job_id:
        raise ValueError()
    # Restart recovery can infer success before the renderer finished verification.
    if type(job.get("exitCode")) is not int or job["exitCode"] != 0:
        raise ValueError()
    name = job["outputName"]
    fmt = job["format"]
    if (
        fmt not in ("m4b", "mp3")
        or not re.fullmatch(r"[\w-]{1,70}-[0-9a-f]{8}", name, re.ASCII)
        or not name.endswith("-" + job_id[:8])
        or str(library / name) != job["outputDir"]
    ):
        raise ValueError()
    root = directory(stack, name, library_fd)
    for run in sorted(os.listdir(root), reverse=True):
        if stat.S_ISDIR(os.stat(run, dir_fd=root, follow_symlinks=False).st_mode):
            with ExitStack() as folders:
                folder = directory(folders, run, root)
                try:
                    return regular(stack, folder, name + "." + fmt), fmt
                except FileNotFoundError:
                    continue
    raise ValueError()


def identity(info):
    return [info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns]


def publish(stack, storage, shelf, source, fmt, names):
    # Serialize retries across server processes. A private receipt identifies
    # the exact staged inode, including after a crash just after link().
    fcntl.flock(storage, fcntl.LOCK_EX)
    receipt = "publication.json"
    try:
        previous = json.load(regular(stack, storage, receipt))
    except FileNotFoundError:
        previous = None
    if previous is not None:
        author, title = map(component, previous["names"])
        try:
            folder = directory(stack, Path(author) / title, shelf)
            info = os.stat(title + "." + fmt, dir_fd=folder, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            if identity(info) != previous["file"] or (names and names != [author, title]):
                conflict()
            reply(available=True, published=True)
    if not names:
        reply(available=True, published=False)

    author, title = names
    try:
        os.mkdir(author, dir_fd=shelf)
    except FileExistsError:
        pass
    parent = directory(stack, author, shelf)
    try:
        os.stat(title, dir_fd=parent, follow_symlinks=False)
    except FileNotFoundError:
        pass
    else:
        conflict()
    temporary = "." + uuid4().hex + ".part"
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644, dir_fd=parent)
    try:
        with os.fdopen(fd, "wb") as output:
            before = identity(os.fstat(source.fileno()))
            shutil.copyfileobj(source, output, 1024 * 1024)
            output.flush()
            os.fsync(fd)
            staged = identity(os.fstat(fd))
            if staged[2] != before[2] or identity(os.fstat(source.fileno())) != before:
                raise ValueError()
        os.mkdir(title, dir_fd=parent)
        try:
            if identity(os.stat(temporary, dir_fd=parent, follow_symlinks=False)) != staged:
                raise ValueError()
            record = uuid4().hex
            try:
                with os.fdopen(
                    os.open(record, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=storage), "w"
                ) as handle:
                    json.dump({"names": names, "file": staged}, handle)
                os.replace(record, receipt, src_dir_fd=storage, dst_dir_fd=storage)
            finally:
                try:
                    os.unlink(record, dir_fd=storage)
                except FileNotFoundError:
                    pass
            folder = directory(stack, title, parent)
            os.link(temporary, title + "." + fmt, src_dir_fd=parent, dst_dir_fd=folder, follow_symlinks=False)
        except Exception:
            os.rmdir(title, dir_fd=parent)
            raise
    finally:
        os.unlink(temporary, dir_fd=parent)
    reply(available=True, published=True)


def main(stack, job_id, metadata):
    if not re.fullmatch(r"[0-9a-f-]{36}", job_id):
        reply(400, error="Invalid job ID.")
    names = None
    if metadata is not None:
        names = [component(metadata.get("author", "Unknown Author")), component(metadata.get("title"))]
    data = Path(os.path.abspath(os.getenv("AUDIOBOOK_WEB_DATA", ".toni-web")))
    library = Path(os.path.abspath(os.getenv("AUDIOBOOK_LIBRARY", data / "library")))
    try:
        data_ids, library_ids = [], []
        data_fd = directory(stack, data, ancestors=data_ids)
        library_fd = directory(stack, library, ancestors=library_ids)
        jobs = directory(stack, "jobs", data_fd)
        storage = directory(stack, job_id, jobs)
        source, fmt = render(stack, jobs, library, library_fd, job_id)
    except (OSError, ValueError, KeyError):
        reply(409, error="A completed render is required.")
    path = Path(os.getenv("AUDIOBOOKSHELF_DIR", ""))
    try:
        if not path.is_absolute():
            raise ValueError()
        # Compare both directions, including the roots, even for aliased paths.
        shelf_ids = []
        shelf = directory(stack, path, ancestors=shelf_ids)
        for private_ids in (data_ids, library_ids):
            if shelf_ids[-1] in private_ids or private_ids[-1] in shelf_ids:
                raise ValueError()
        if not os.access(".", os.W_OK | os.X_OK, dir_fd=shelf):
            raise ValueError()
    except (OSError, ValueError):
        if names:
            reply(503, error="Audiobookshelf destination unavailable.")
        reply(available=False, published=False)
    try:
        publish(stack, storage, shelf, source, fmt, names)
    except (NotADirectoryError, FileExistsError):
        conflict()


if __name__ == "__main__":
    with ExitStack() as resources:
        main(resources, sys.argv[1], json.loads(sys.argv[2]))
