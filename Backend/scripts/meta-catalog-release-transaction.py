"""Install or revert the static catalogue publisher while the existing cron flock is held."""
import argparse
import fcntl
import hashlib
import json
import os
import re
import stat
import tempfile
from pathlib import Path

BASE = "f92a409dd2906392ab522d56d18e28dfbba9093e"
FILES = (
    "scripts/validateMetaCatalogCsv.py",
    "src/services/metaCatalogLock.js",
    "src/services/metaCatalogMediaFeed.js",
    "scripts/meta-catalog-media-feed.js",
    "scripts/meta-catalog-image-worker.js",
)
KEYS = (
    b"META_CATALOG_MEDIA_FEED_ENABLED", b"META_CATALOG_MEDIA_FEED_PATH",
    b"META_CATALOG_MEDIA_STATE_DIR", b"META_CATALOG_MEDIA_BASELINE_SHA256",
)
KEY = re.compile(rb"^[ \t]*(?:export[ \t]+)?(" + b"|".join(KEYS) + rb")[ \t]*=")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return None if data is None else hashlib.sha256(data).hexdigest()


def read(path, optional=False):
    try:
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as handle:
            info = os.fstat(handle.fileno())
            require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid(), f"Unsafe file {path}")
            return handle.read(), stat.S_IMODE(info.st_mode)
    except FileNotFoundError:
        if optional:
            return None, None
        raise


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def replace(path, data, mode, expected):
    require(path.parent.resolve(strict=True) == path.parent, f"Unsafe parent {path.parent}")
    if data is None:
        require(read(path, True)[0] == expected, f"Changed during release: {path}")
        path.unlink()
        sync_directory(path.parent)
        return
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".meta-release-", delete=False) as handle:
        pending = Path(handle.name)
        try:
            os.fchmod(handle.fileno(), mode)
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
            require(read(path, True)[0] == expected, f"Changed during release: {path}")
            pending.replace(path)
            sync_directory(path.parent)
        finally:
            pending.unlink(missing_ok=True)


def entries(data):
    result = {}
    for line in data.splitlines(keepends=True):
        matched = KEY.match(line)
        if matched:
            key = matched[1]
            require(key not in result, "Duplicate media setting")
            # The four release keys use single-line values.
            value = line.split(b"=", 1)[1].strip()
            require(re.fullmatch(rb"""(?:[A-Za-z0-9_./-]*|'[A-Za-z0-9_./-]*'|"[A-Za-z0-9_./-]*")(?:[ \t]*#[^\r\n]*)?""", value),
                    "Unexpected media setting syntax")
            result[key] = line
    return result


def edit_env(path, updates):
    original, mode = read(path)
    require(not mode & 0o077, "Environment must be private")
    existing = entries(original)
    output = []
    for line in original.splitlines(keepends=True):
        matched = KEY.match(line)
        key = matched[1] if matched else None
        replacement = updates.get(key, line)
        if replacement is not None:
            output.append(replacement)
    for key in updates:
        if key not in existing and updates[key] is not None:
            if output and not output[-1].endswith(b"\n"):
                output.append(b"\n")
            output.append(updates[key])
    result = b"".join(output)
    if result != original:
        replace(path, result, mode, original)


def settings(args, flag):
    values = (flag, str(args.feed), str(args.state), args.approved)
    require(re.fullmatch("[a-f0-9]{64}", args.approved), "Invalid approved feed SHA")
    require(all(re.fullmatch(r"/[A-Za-z0-9_./-]+", value) for value in values[1:3]), "Invalid feed or state path")
    return {key: key + b"=" + value.encode() + b"\n" for key, value in zip(KEYS, values)}


def transaction(args):
    env = args.backend / ".env"
    if args.mode in ("disable", "rollback", "recover"):
        edit_env(env, {KEYS[0]: KEYS[0] + b"=false\n"})
    if args.mode == "disable":
        print("Catalogue media publication disabled")
        return
    record = args.job / "backup" / "backend-transaction"
    marker = record / "before.json"
    manifest = json.loads(read(args.job / "package/inventory.json")[0])
    require(manifest["baseline"] == BASE, "Unexpected baseline")
    hashes = {row["path"]: row for row in manifest["files"]}
    files = {}
    for name in FILES:
        row = hashes["Backend/" + name]
        candidate, _ = read(args.job / "source/Backend" / name)
        require(digest(candidate) == row["after_sha256"], f"Candidate checksum mismatch: {name}")
        files[name] = (row["before_sha256"], candidate)

    def verify(after=False):
        for name, (before_sha, candidate) in files.items():
            actual, _ = read(args.backend / name, True)
            require(digest(actual) == (digest(candidate) if after else before_sha), f"Live checksum mismatch: {name}")

    def restore(allow_partial=False):
        edit_env(env, {KEYS[0]: KEYS[0] + b"=false\n"})
        info = json.loads(read(marker)[0])
        originals = {}
        for index, (name, (before_sha, candidate)) in enumerate(files.items()):
            backup = read(record / str(index))[0] if before_sha else None
            require(digest(backup) == before_sha, f"Backup checksum mismatch: {name}")
            actual, _ = read(args.backend / name, True)
            require(actual == candidate or (allow_partial and actual == backup), f"Unexpected installed bytes: {name}")
            originals[name] = backup
        for name in reversed(FILES):
            actual, _ = read(args.backend / name, True)
            if actual != originals[name]:
                replace(args.backend / name, originals[name], info["modes"][name], actual)
        verify()
        edit_env(env, {key: bytes.fromhex(info["env"][key.decode()]) if key.decode() in info["env"] else None for key in KEYS})

    if args.mode == "activate":
        verify(after=True)
        edit_env(env, settings(args, "true"))
    elif args.mode in ("rollback", "recover"):
        restore(allow_partial=args.mode == "recover")
    else:
        verify()
        require(digest(read(args.feed)[0]) == args.approved, "Live feed differs from the approved checksum")
        state = args.state
        require(state.resolve() == state and "public_html" not in state.parts, "State must be outside public_html")
        state.mkdir(mode=0o700, exist_ok=True)
        require(state.is_dir() and state.stat().st_uid == os.getuid() and not state.stat().st_mode & 0o077, "Unsafe state directory")
        before_env, env_mode = read(env)
        require(not env_mode & 0o077, "Environment must be private")
        before_settings = entries(before_env)
        updates = settings(args, "false")
        record.mkdir(mode=0o700)
        modes = {}
        for index, name in enumerate(FILES):
            data, mode = read(args.backend / name, True)
            require(digest(data) == files[name][0], f"Live checksum mismatch: {name}")
            modes[name] = mode
            if data is not None:
                replace(record / str(index), data, 0o600, None)
        info = {"modes": modes, "env": {key.decode(): value.hex() for key, value in before_settings.items()}}
        replace(marker, json.dumps(info).encode(), 0o600, None)
        try:
            edit_env(env, updates)
            for name, (before_sha, candidate) in files.items():
                actual, mode = read(args.backend / name, True)
                require(digest(actual) == before_sha, f"Live checksum mismatch: {name}")
                replace(args.backend / name, candidate, mode or 0o644, actual)
            verify(after=True)
        except BaseException:
            restore(allow_partial=True)
            raise
    print(f"Catalogue Backend transaction completed: {args.mode}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("install", "activate", "disable", "rollback", "recover"))
    for argument in ("backend", "job", "lock", "feed", "state"):
        parser.add_argument(argument, type=Path)
    parser.add_argument("approved")
    args = parser.parse_args()
    for pathname in (args.backend, args.job, args.lock, args.feed, args.state):
        require(pathname.is_absolute() and pathname.resolve() == pathname, "Paths must be absolute and nonsymlinked")
    fd = os.open(args.lock, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "rb") as lock:
        info = os.fstat(lock.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid(), "Unsafe cron lock")
        fcntl.flock(lock, fcntl.LOCK_EX)
        transaction(args)


if __name__ == "__main__":
    main()
