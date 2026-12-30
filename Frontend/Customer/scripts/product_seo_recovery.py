"""Persistent recovery for product SEO snapshot publication."""

from pathlib import Path
from datetime import datetime, timezone
import hashlib
import json
import os
import re
import stat
import tempfile
import uuid
from shop_crawl import listing_file


PRODUCT_FILENAME = re.compile(
    r"[A-Za-z0-9-]+-"
    r"[a-fA-F0-9]{8}-"
    r"[a-fA-F0-9]{4}-"
    r"[a-fA-F0-9]{4}-"
    r"[a-fA-F0-9]{4}-"
    r"[a-fA-F0-9]{12}\.html"
)


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def timestamp():
    return datetime.now(timezone.utc).isoformat()


def checksum(content):
    return hashlib.sha256(content).hexdigest()


def sync_directory(directory):
    fd = os.open(
        directory,
        os.O_RDONLY | os.O_DIRECTORY
    )

    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def atomic_write(target, content, mode=0o644):
    target = Path(target)

    require(
        not target.is_symlink(),
        f"Unsafe target: {target}"
    )

    fd, temporary = tempfile.mkstemp(
        prefix=".seo-",
        suffix=".tmp",
        dir=target.parent
    )

    try:
        with os.fdopen(fd, "wb") as output:
            output.write(content)
            output.flush()
            os.fchmod(output.fileno(), mode)
            os.fsync(output.fileno())

        os.replace(temporary, target)

        sync_directory(target.parent)

    finally:
        Path(temporary).unlink(missing_ok=True)


from landing_inventory import FILE as LANDING_FILE, DIRECTORIES, INVENTORY


VARIANT_FILENAME = re.compile(
    r"product-variants/[a-z0-9]+(?:-[a-z0-9]+)*-"
    r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/"
    r"[1-9][0-9]{0,19}\.html", re.I | re.ASCII
)


def variant_filename(name):
    return isinstance(name, str) and bool(VARIANT_FILENAME.fullmatch(name)) and len(name.split("/")[1]) <= 228 and name.startswith("product-variants/") and name.endswith(".html")


def checked_nested_path(root, name):
    """Reject symlinks and non-directory ancestors, including dangling links."""
    target = root / name
    for parent in target.parents:
        if parent == root:
            break
        require(not parent.is_symlink() and (not parent.exists() or parent.is_dir()),
                f"Unsafe nested directory: {parent}")
    require(not root.is_symlink() and root.is_dir(), f"Unsafe nested root: {root}")
    return target


def ensure_variant_parent(live, target):
    """Create only reviewed public variant directories, under publisher lock."""
    name = target.relative_to(live).as_posix()
    require(variant_filename(name), "Invalid variant publication path")
    checked_nested_path(live, name)
    for directory in (live / "product-variants", target.parent):
        if not directory.exists():
            directory.mkdir(mode=0o755)
            directory.chmod(0o755)
            sync_directory(directory.parent)
        require(not directory.is_symlink() and directory.is_dir()
                and stat.S_IMODE(directory.stat().st_mode) == 0o755,
                f"Unsafe variant directory permissions: {directory}")


def backup_path(root, name, create=False):
    target = checked_nested_path(root, name)
    if variant_filename(name):
        for directory in (root / "product-variants", target.parent):
            if create and not directory.exists():
                directory.mkdir(mode=0o700)
                directory.chmod(0o700)
                sync_directory(directory.parent)
            require(directory.is_dir() and not directory.is_symlink()
                    and stat.S_IMODE(directory.stat().st_mode) == 0o700,
                    f"Unsafe variant backup directory: {directory}")
    return target


def publication_name(live, target):
    require(live in target.parents, "Publication target outside product directory")
    relative = target.relative_to(live).as_posix()
    return relative if variant_filename(relative) else target.name


def publication_target(live, name):
    if variant_filename(name):
        target = checked_nested_path(live, name)
        for directory in (live / "product-variants", target.parent):
            require(not directory.exists() or stat.S_IMODE(directory.stat().st_mode) == 0o755,
                    f"Unsafe variant directory permissions: {directory}")
        return target
    if isinstance(name, str) and (listing_file(name) or LANDING_FILE.fullmatch(name) or name in DIRECTORIES | {INVENTORY,"sitemap.xml","index.html"}):
        return live / name
    validate_filename(name)
    return live / "product" / name


def can_retire(name):
    return bool(variant_filename(name) or LANDING_FILE.fullmatch(name) or PRODUCT_FILENAME.fullmatch(name) or (listing_file(name) and name != "shop.html"))

def validate_filename(name):
    require(
        isinstance(name, str)
        and PRODUCT_FILENAME.fullmatch(name),
        f"Invalid recovery filename: {name}"
    )


def validate_paths(live, recovery_root):
    live = Path(live).resolve()
    recovery_root = Path(recovery_root)

    require(
        not recovery_root.is_symlink(),
        "Recovery directory must not be a symlink"
    )

    recovery_root = recovery_root.resolve()

    require(
        recovery_root != live
        and live not in recovery_root.parents
        and recovery_root not in live.parents,
        "Recovery directory must be separate from live website"
    )

    destination = live / "product"

    require(
        destination.is_dir()
        and not destination.is_symlink(),
        "Unsafe live product directory"
    )

    return live, destination, recovery_root


def prepare_recovery_root(recovery_root):
    recovery_root.mkdir(
        parents=True,
        exist_ok=True,
        mode=0o700
    )

    info = recovery_root.stat()

    require(
        recovery_root.is_dir()
        and not recovery_root.is_symlink()
        and info.st_uid == os.getuid()
        and stat.S_IMODE(info.st_mode) & 0o077 == 0,
        "Recovery directory must be private and owned by current user"
    )

    sync_directory(recovery_root.parent)


class PublicationTransaction:

    def __init__(self, directory, manifest):
        self.directory = Path(directory)
        self.manifest = manifest
        self.live = Path(manifest["live"])
        self.destination = self.live / "product"

    @property
    def manifest_path(self):
        return self.directory / "manifest.json"

    def save(self):
        content = json.dumps(
            self.manifest,
            indent=2,
            ensure_ascii=True,
            allow_nan=False
        ).encode("utf-8")

        atomic_write(
            self.manifest_path,
            content,
            mode=0o600
        )

    @classmethod
    def prepare(cls, live, recovery_root, new, changed, retired=()):
        live, destination, recovery_root = validate_paths(
            live, recovery_root
        )

        prepare_recovery_root(recovery_root)

        pending = pending_transactions(
            live, recovery_root
        )

        require(
            not pending,
            "Incomplete publication requires recovery"
        )

        identifier = (
            datetime.now(timezone.utc)
            .strftime("%Y%m%dT%H%M%S")
            + "-"
            + uuid.uuid4().hex
        )

        final_directory = recovery_root / identifier

        directory = Path(tempfile.mkdtemp(
            prefix=".initializing-",
            dir=recovery_root
        ))

        backup_dir = directory / "backup"
        backup_dir.mkdir(mode=0o700)

        manifest = {
            "version": 1,
            "id": identifier,
            "live": str(live),
            "state": "preparing",
            "created_at": timestamp(),
            "updated_at": timestamp(),
            "created_directories": [],
            "entries": []
        }

        transaction = cls(directory, manifest)

        transaction.save()

        sync_directory(directory)

        os.rename(directory, final_directory)

        sync_directory(recovery_root)

        directory = final_directory
        transaction.directory = directory
        backup_dir = directory / "backup"

        seen = set()

        for operation, records in (
            ("new", new),
            ("changed", changed),
            ("retired", retired)
        ):
            for target, content in records:

                target = Path(target)

                name = publication_name(live, target)
                approved = publication_target(live, name)
                require(operation != "retired" or can_retire(name), "Invalid retirement")
                require(name != "index.html" or operation == "changed", "Only an existing homepage can be updated")

                require(
                    target == approved,
                    "Publication target outside product directory"
                )

                require(
                    name not in seen,
                    "Duplicate publication target"
                )

                seen.add(name)

                require(
                    isinstance(content, bytes),
                    "Invalid publication content"
                )

                require(
                    not target.is_symlink(),
                    f"Unsafe publication target: {target}"
                )

                entry = {
                    "name": name,
                    "operation": operation,
                    "published_sha256": None if operation == "retired" else checksum(content)
                }

                if operation in {"changed", "retired"}:

                    require(
                        target.is_file(),
                        f"Original snapshot missing: {target}"
                    )

                    info = target.stat()

                    original = target.read_bytes()

                    backup = backup_path(backup_dir, name, create=True)

                    atomic_write(
                        backup,
                        original,
                        mode=0o600
                    )

                    entry.update({
                        "original_sha256": checksum(original),
                        "original_mode": stat.S_IMODE(
                            info.st_mode
                        ),
                        "original_atime_ns": info.st_atime_ns,
                        "original_mtime_ns": info.st_mtime_ns
                    })

                    require(
                        checksum(backup.read_bytes())
                        == entry["original_sha256"],
                        "Backup checksum mismatch"
                    )

                else:
                    require(
                        not target.exists(),
                        f"New target already exists: {target}"
                    )

                if variant_filename(name):
                    for parent in (live / "product-variants",target.parent):
                        relative = parent.relative_to(live).as_posix()
                        if not parent.exists() and relative not in manifest["created_directories"]:
                            manifest["created_directories"].append(relative)
                manifest["entries"].append(entry)

        sync_directory(backup_dir)
        sync_directory(directory)

        manifest["state"] = "prepared"
        manifest["updated_at"] = timestamp()

        transaction.save()

        print(
            "Recovery transaction prepared:",
            identifier
        )

        print(
            "Existing snapshots backed up:",
            len(changed) + len(retired)
        )

        print(
            "New snapshots recorded:",
            len(new)
        )

        return transaction

    def bind_frontend_identity(self):
        require(
            self.manifest["state"] == "prepared",
            "Frontend identity must be bound before publication"
        )

        shell = self.live / "app-shell.html"

        require(
            shell.is_file() and not shell.is_symlink(),
            "Frontend shell missing or unsafe"
        )

        self.manifest["frontend_shell_sha256"] = checksum(
            shell.read_bytes()
        )

        self.save()

    def verify_frontend_identity(self):
        expected = self.manifest.get(
            "frontend_shell_sha256"
        )

        require(
            isinstance(expected, str)
            and re.fullmatch(r"[0-9a-f]{64}", expected),
            "Missing or invalid frontend identity"
        )

        shell = self.live / "app-shell.html"

        require(
            shell.is_file() and not shell.is_symlink(),
            "Frontend shell missing or unsafe"
        )

        require(
            checksum(shell.read_bytes()) == expected,
            "Frontend changed since SEO publication; "
            "automatic recovery blocked"
        )

    def reload(self):
        require(
            self.manifest_path.is_file()
            and not self.manifest_path.is_symlink(),
            "Recovery manifest missing"
        )

        persisted = json.loads(
            self.manifest_path.read_text(encoding="utf-8")
        )

        require(
            isinstance(persisted, dict)
            and persisted.get("version") == 1
            and persisted.get("id") == self.directory.name
            and persisted.get("live") == str(self.live)
            and isinstance(persisted.get("entries"), list),
            "Invalid persisted recovery manifest"
        )

        self.manifest = persisted

        return persisted["state"]

    def verify_original(self, target):
        target = Path(target)

        require(
            self.destination.is_dir()
            and not self.destination.is_symlink(),
            "Unsafe publication destination"
        )

        require(
            target == publication_target(self.live, publication_name(self.live, target)),
            "Publication target outside product directory"
        )

        require(
            not target.is_symlink(),
            f"Unsafe publication target: {target}"
        )

        entries = [
            entry for entry in self.manifest["entries"]
            if entry["name"] == publication_name(self.live, target)
        ]

        require(
            len(entries) == 1,
            f"Publication target not recorded: {target}"
        )

        entry = entries[0]

        if entry["operation"] == "new":
            require(
                not target.exists(),
                f"New target appeared during publication: {target}"
            )

        elif entry["operation"] in {"changed", "retired"}:
            require(
                target.is_file()
                and checksum(target.read_bytes())
                    == entry["original_sha256"]
                and stat.S_IMODE(target.stat().st_mode)
                    == entry["original_mode"],
                f"Original snapshot changed: {target}"
            )

        else:
            raise RuntimeError(
                "Unknown publication operation"
            )

    def begin(self):
        require(
            self.manifest["state"] == "prepared",
            "Transaction is not prepared"
        )

        for entry in self.manifest["entries"]:
            self.verify_original(
                publication_target(self.live, entry["name"])
            )

        self.manifest["state"] = "publishing"
        self.manifest["updated_at"] = timestamp()

        self.save()

    def commit(self):
        require(
            self.manifest["state"] == "publishing",
            "Transaction is not publishing"
        )

        for entry in self.manifest["entries"]:

            target = publication_target(self.live, entry["name"])

            if entry["operation"] == "retired":
                require(not target.exists() and not target.is_symlink(), "Retired listing still exists")
                if variant_filename(entry["name"]) and target.parent.is_dir():
                    sync_directory(target.parent)
                continue
            require(
                not target.is_symlink()
                and target.is_file()
                and checksum(target.read_bytes())
                    == entry["published_sha256"],
                f"Published snapshot verification failed: {target}"
            )

        sync_directory(self.destination)
        sync_directory(self.live)

        self.manifest["state"] = "committed"
        self.manifest["updated_at"] = timestamp()

        self.save()

        print(
            "Recovery transaction committed:",
            self.manifest["id"]
        )

    def rollback(self):
        state = self.reload()

        if (
            state in {"publishing", "rolling_back"}
            and "frontend_shell_sha256" in self.manifest
        ):
            self.verify_frontend_identity()

        if state == "rolled_back":
            return

        require(
            state in {
                "prepared",
                "publishing",
                "rolling_back"
            },
            f"Transaction cannot be rolled back: {state}"
        )

        require(
            self.destination.is_dir()
            and not self.destination.is_symlink(),
            "Unsafe recovery destination"
        )

        # Validate every recovery entry before
        # modifying any website file.

        seen = set()

        for entry in self.manifest["entries"]:

            name = entry["name"]

            publication_target(self.live, name)
            require(entry["operation"] != "retired" or can_retire(name), "Invalid retirement")
            require(name != "index.html" or entry["operation"] == "changed", "Only an existing homepage can be recovered")

            require(
                name not in seen,
                "Duplicate recovery entry"
            )

            seen.add(name)

            target = publication_target(self.live, name)

            require(
                not target.is_symlink(),
                f"Unsafe recovery target: {target}"
            )

            current = None

            if target.exists():

                require(
                    target.is_file(),
                    f"Invalid recovery target: {target}"
                )

                current = checksum(
                    target.read_bytes()
                )

            if entry["operation"] in {"changed", "retired"}:

                backup = (
                    backup_path(self.directory / "backup", name)
                )

                require(
                    backup.is_file()
                    and not backup.is_symlink()
                    and checksum(backup.read_bytes())
                        == entry["original_sha256"],
                    f"Invalid recovery backup: {name}"
                )

                require(
                    current in {
                        None,
                        entry["original_sha256"],
                        entry["published_sha256"]
                    },
                    f"Unexpected external modification: {name}"
                )

            elif entry["operation"] == "new":

                require(
                    current in {
                        None,
                        entry["published_sha256"]
                    },
                    f"Unexpected new file content: {name}"
                )

            else:
                raise RuntimeError(
                    "Unknown recovery operation"
                )

        self.manifest["state"] = "rolling_back"
        self.manifest["updated_at"] = timestamp()

        self.save()

        for entry in self.manifest["entries"]:

            name = entry["name"]

            target = publication_target(self.live, name)

            if entry["operation"] in {"changed", "retired"}:

                backup = (
                    backup_path(self.directory / "backup", name)
                )

                original = backup.read_bytes()

                require(
                    checksum(original)
                    == entry["original_sha256"],
                    f"Recovery backup changed: {name}"
                )

                if variant_filename(name):
                    ensure_variant_parent(self.live, target)

                if (
                    not target.is_file()
                    or checksum(target.read_bytes())
                        != entry["original_sha256"]
                ):
                    atomic_write(
                        target,
                        original,
                        mode=entry["original_mode"]
                    )

                os.chmod(
                    target,
                    entry["original_mode"]
                )

                os.utime(
                    target,
                    ns=(
                        entry["original_atime_ns"],
                        entry["original_mtime_ns"]
                    )
                )

                require(
                    checksum(target.read_bytes())
                    == entry["original_sha256"],
                    f"Restored checksum mismatch: {name}"
                )

                if variant_filename(name):
                    sync_directory(target.parent)

            else:
                target.unlink(missing_ok=True)
                if variant_filename(name) and target.parent.is_dir():
                    sync_directory(target.parent)

                require(
                    not target.exists(),
                    f"New snapshot removal failed: {name}"
                )

        # Old journals predate directory recording and retain their original behaviour.
        allowed_parents = {p for entry in self.manifest["entries"] if variant_filename(entry["name"])
                           for p in ("product-variants", str(Path(entry["name"]).parent))}
        for name in reversed(self.manifest.get("created_directories", [])):
            require(name in allowed_parents, "Unrecognized recovery directory")
            directory = self.live / name
            require(not directory.is_symlink(), "Unsafe recovery directory")
            if directory.exists():
                directory.rmdir()
                sync_directory(directory.parent)
        sync_directory(self.destination)
        sync_directory(self.live)

        self.manifest["state"] = "rolled_back"
        self.manifest["updated_at"] = timestamp()

        self.save()

        print(
            "Recovery transaction rolled back:",
            self.manifest["id"]
        )


def pending_transactions(live, recovery_root):
    live, destination, recovery_root = validate_paths(
        live, recovery_root
    )

    if not recovery_root.exists():
        return []

    info = recovery_root.stat()

    require(
        recovery_root.is_dir()
        and info.st_uid == os.getuid()
        and stat.S_IMODE(info.st_mode) & 0o077 == 0,
        "Unsafe recovery directory"
    )

    pending = []

    for directory in sorted(recovery_root.iterdir()):

        require(
            directory.is_dir()
            and not directory.is_symlink(),
            f"Unexpected recovery entry: {directory}"
        )

        if directory.name.startswith(".initializing-"):
            info = directory.stat()

            require(
                info.st_uid == os.getuid()
                and stat.S_IMODE(info.st_mode) & 0o077 == 0,
                "Unsafe initialization directory"
            )

            continue

        manifest_path = directory / "manifest.json"

        require(
            manifest_path.is_file()
            and not manifest_path.is_symlink(),
            f"Recovery manifest missing: {directory}"
        )

        manifest = json.loads(
            manifest_path.read_text(encoding="utf-8")
        )

        require(
            isinstance(manifest, dict)
            and manifest.get("version") == 1
            and manifest.get("id") == directory.name
            and manifest.get("live") == str(live)
            and isinstance(manifest.get("entries"), list),
            f"Invalid recovery manifest: {directory}"
        )

        state = manifest.get("state")

        require(
            state in {
                "preparing",
                "prepared",
                "publishing",
                "rolling_back",
                "committed",
                "rolled_back",
                "abandoned"
            },
            f"Unknown recovery state: {state}"
        )

        if state in {
            "preparing",
            "prepared",
            "publishing",
            "rolling_back"
        }:
            pending.append(
                PublicationTransaction(
                    directory,
                    manifest
                )
            )

    return pending


def recover_pending(live, recovery_root):
    pending = pending_transactions(
        live, recovery_root
    )

    require(
        len(pending) <= 1,
        "Multiple incomplete transactions require manual review"
    )

    for transaction in pending:

        state = transaction.manifest["state"]

        if state in {"preparing", "prepared"}:

            # No publication may begin before a
            # prepared manifest is persisted.

            transaction.manifest["state"] = "abandoned"
            transaction.manifest["updated_at"] = timestamp()

            transaction.save()

            print(
                "Incomplete backup preparation abandoned:",
                transaction.manifest["id"]
            )

        else:
            transaction.rollback()

    return len(pending)
