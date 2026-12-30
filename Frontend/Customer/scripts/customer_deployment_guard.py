"""Coordinate Customer activation with SEO publication and recovery."""

from contextlib import contextmanager
from pathlib import Path
import fcntl
import os
import stat

from product_seo_recovery import pending_transactions


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def validate_lock(path, live, recovery_root):
    path = Path(path)

    require(
        not path.is_symlink(),
        "Unsafe deployment lock symlink"
    )

    path = path.resolve()

    require(
        path != live
        and live not in path.parents
        and path != recovery_root
        and recovery_root not in path.parents,
        "Lock must be outside live and recovery directories"
    )

    require(
        path.parent.is_dir(),
        "Lock parent directory missing"
    )

    return path


@contextmanager
def exclusive_lock(path):
    fd = os.open(
        path,
        os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW,
        0o600
    )

    try:
        info = os.fstat(fd)

        require(
            stat.S_ISREG(info.st_mode)
            and info.st_uid == os.getuid()
            and info.st_nlink == 1,
            "Unsafe deployment lock file"
        )

        try:
            fcntl.flock(
                fd,
                fcntl.LOCK_EX | fcntl.LOCK_NB
            )
        except BlockingIOError as error:
            raise RuntimeError(
                f"Deployment lock busy: {path}"
            ) from error

        current = path.stat(follow_symlinks=False)

        require(
            current.st_dev == info.st_dev
            and current.st_ino == info.st_ino,
            "Deployment lock changed during acquisition"
        )

        yield fd

    finally:
        os.close(fd)


@contextmanager
def deployment_guard(
    live,
    refresh_lock=None,
    publisher_lock=None,
    recovery_root=None
):
    live = Path(live)

    require(
        live.is_dir() and not live.is_symlink(),
        "Unsafe live website directory"
    )

    live = live.resolve()

    if refresh_lock is None:
        refresh_lock = (
            os.environ.get("SW_SEO_LOCK")
            or Path.home()
            / "southwest-customer-publish.lock"
        )

    if publisher_lock is None:
        publisher_lock = (
            os.environ.get("SW_SEO_PUBLISHER_LOCK")
            or live.parent
            / ("." + live.name + "-seo-publisher.lock")
        )

    if recovery_root is None:
        recovery_root = (
            os.environ.get("SW_SEO_RECOVERY_ROOT")
            or live.parent
            / ("." + live.name + "-seo-recovery")
        )

    recovery_root = Path(recovery_root)

    require(
        not recovery_root.is_symlink(),
        "Unsafe recovery directory symlink"
    )

    recovery_root = recovery_root.resolve()

    require(
        recovery_root != live
        and live not in recovery_root.parents
        and recovery_root not in live.parents,
        "Recovery directory overlaps live website"
    )

    refresh_lock = validate_lock(
        refresh_lock, live, recovery_root
    )

    publisher_lock = validate_lock(
        publisher_lock, live, recovery_root
    )

    require(
        refresh_lock != publisher_lock,
        "Deployment locks must be distinct"
    )

    # Match the existing SEO shell acquisition order.
    with exclusive_lock(refresh_lock) as refresh_fd:
        with exclusive_lock(publisher_lock) as publisher_fd:

            pending = pending_transactions(
                live,
                recovery_root
            )

            require(
                not pending,
                "Incomplete SEO transaction blocks deployment"
            )

            # The caller must complete activation and any
            # necessary rollback before leaving this context.
            yield (refresh_fd, publisher_fd)
