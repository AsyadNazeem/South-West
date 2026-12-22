"""Activate or roll back a sealed Customer release under the existing production locks."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat
import tempfile

from customer_release import BUNDLE, IDENTITY, PAGES, digest, require, scan
from customer_deployment_guard import deployment_guard

MANIFESTS = ("inventory.json", "backup-sha256.json", "payload-sha256.json",
             "hosting-config-sha256.json", "live-root")
GATEWAYS = {"product-route.php", "landing-route.php", "storefront-seo-route.php"}


def allowed(name):
    return name in PAGES | GATEWAYS | {
        ".htaccess", "sitemap.xml", "utility-shell.html", "shop-filtered.html",
        "browse-filtered.html", "landing-inventory.json",
    } or BUNDLE.fullmatch(name) or re.fullmatch(
        rf"product/{IDENTITY}(?:\.html|/index\.html)|product-variants/{IDENTITY}/[1-9][0-9]*\.html"
        r"|shop-page-[1-9][0-9]{0,3}\.html|landing-(?:category|brand)-[a-z0-9-]+--[1-9][0-9]*\.html",
        name,
    )


def checked_hash(path):
    require(path.resolve() == path, f"Symlink in release path: {path}")
    if not path.exists():
        return None
    info = path.stat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid(), f"Unsafe release file: {path}")
    return digest(path)


def atomic_write(path, payload, mode):
    missing = []
    parent = path.parent
    while not parent.exists():
        missing.append(parent)
        parent = parent.parent
    for directory in reversed(missing):
        directory.mkdir()
        directory.chmod(0o755)
    fd, name = tempfile.mkstemp(dir=path.parent, prefix=".seo-release-")
    temp = Path(name)
    try:
        with os.fdopen(fd, "wb") as output:
            os.fchmod(output.fileno(), mode)
            output.write(payload)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def seal(job):
    for name in MANIFESTS:
        require(checked_hash(job / name) is not None, f"Missing release metadata: {name}")
    return sha256(b"".join(bytes.fromhex(digest(job / name)) for name in MANIFESTS)).hexdigest()


class Release:
    def __init__(self, job, live, expected):
        require(job.resolve() == job and live.resolve() == live and not (
            job == live or live in job.parents or job in live.parents), "Overlapping or unsafe roots")
        require(job.is_dir() and job.stat().st_uid == os.getuid() and not job.stat().st_mode & 0o077,
                "Release job must be private and account-owned")
        require((job / "READY").is_file() and seal(job) == expected, "Unsealed or incomplete release")
        require((job / "live-root").read_text() == str(live), "Release belongs to another live root")
        self.live, self.job = live, job
        self.before = json.loads((job / "backup-sha256.json").read_text())
        self.after = json.loads((job / "payload-sha256.json").read_text())
        hosting = json.loads((job / "hosting-config-sha256.json").read_text())
        require(".htaccess" not in self.after and self.before.get(".htaccess") == hosting["live"],
                "Invalid hosting inventory")
        require(scan(job / "backup") == set(self.before) and scan(job / "payload") == set(self.after),
                "Backup or payload inventory mismatch")
        self.after[".htaccess"] = hosting["merged"]
        inventory = json.loads((job / "inventory.json").read_text())
        retired = set(inventory["retire_with_previous_tree"]) | set(inventory["obsolete_listing_files"])
        variant_retired = set(inventory.get("retire_variant_snapshots", []))
        moves = inventory.get("variant_migrations", [])
        require({move["from"] for move in moves} == variant_retired
                and len(moves) == len(variant_retired)
                and all(move["to"] in self.after and self.before.get(move["from"]) == move["before_sha256"]
                        and move["from"] not in self.after
                        and all(move[key].startswith("product-variants/") for key in ("from", "to"))
                        for move in moves), "Invalid sealed variant retirements")
        self.variant_retired = variant_retired
        require(self.before.keys() - self.after.keys() <= retired | variant_retired, "Unapproved retirements in backup")
        require(inventory["live_config_sha256"] == hosting["live"] and
                inventory["merged_config_sha256"] == hosting["merged"], "Hosting manifest mismatch")
        self.names = self.before.keys() | self.after.keys()
        for name in sorted(self.names):
            require(allowed(name), f"Outside selective release scope: {name}")
            if name in self.before:
                require(checked_hash(job / "backup" / name) == self.before[name], f"Backup mismatch: {name}")
            if name in self.after:
                require(checked_hash(self.source(name, True)) == self.after[name], f"Payload mismatch: {name}")

    def source(self, name, forward):
        if forward and name == ".htaccess":
            return self.job / "merged.htaccess"
        return self.job / ("payload" if forward else "backup") / name

    def check(self, forward):
        for name in sorted(self.names):
            current = checked_hash(self.live / name)
            acceptable = {self.before.get(name)}
            if not forward:
                acceptable.add(self.after.get(name))
            require(current in acceptable, f"Unknown current bytes: {name}")

    def change(self, forward):
        order = lambda name: (4 if name == ".htaccess" else 3 if name in self.variant_retired else 0 if name.startswith("assets/") else
                              1 if name in GATEWAYS else 2, name)
        target, other = (self.after, self.before) if forward else (self.before, self.after)
        paths = sorted(self.names, key=order, reverse=not forward)
        for name in paths:
            destination = self.live / name
            existing = checked_hash(destination)
            if existing == target.get(name):
                continue
            require(existing == other.get(name), f"Changed during transaction: {name}")
            if name not in target:
                destination.unlink()
                continue
            source = self.source(name, forward)
            payload = source.read_bytes()
            require(sha256(payload).hexdigest() == target[name], f"Changed staged bytes: {name}")
            mode_path = self.job / "backup" / name
            mode = stat.S_IMODE(mode_path.stat().st_mode) if name in self.before else 0o644
            atomic_write(destination, payload, mode)
            require(checked_hash(destination) == target[name], f"Write verification failed: {name}")


def switch(pointer, target):
    with tempfile.TemporaryDirectory(dir=pointer.parent, prefix=".seo-pointer-") as directory:
        link = Path(directory) / "source"
        link.symlink_to(target)
        os.replace(link, pointer)


def transact(release, forward, pointer, previous, candidate):
    require(pointer.parent.resolve() == pointer.parent and pointer.is_symlink()
            and pointer.lstat().st_uid == os.getuid() and release.live not in pointer.parents,
            "Expected the existing private account-owned SEO symlink")
    require(Path(candidate).is_absolute() and Path(candidate).is_dir() and
            (pointer.parent / previous).is_dir() and previous != candidate, "Invalid SEO source targets")
    current = os.readlink(pointer)
    require(current == previous or (not forward and current == candidate), "Unknown SEO source pointer")
    release.check(forward)
    if not forward:
        release.change(False)
        switch(pointer, previous)
        return
    try:
        release.change(True)
        switch(pointer, candidate)
    except BaseException:
        release.check(False)
        release.change(False)
        switch(pointer, previous)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("seal", "activate", "rollback"))
    parser.add_argument("job", type=Path)
    parser.add_argument("--live", type=Path)
    parser.add_argument("--seal")
    parser.add_argument("--pointer", type=Path)
    parser.add_argument("--previous")
    parser.add_argument("--candidate")
    args = parser.parse_args()
    if args.mode == "seal":
        print(seal(args.job))
        return
    require(all((args.live, args.seal, args.pointer, args.previous, args.candidate)),
            "Live root, approved seal and exact before/after source pointer targets are required")
    with deployment_guard(args.live):
        release = Release(args.job, args.live, args.seal)
        transact(release, args.mode == "activate", args.pointer, args.previous, args.candidate)
    print(f"Customer release {args.mode} completed")


if __name__ == "__main__":
    main()
