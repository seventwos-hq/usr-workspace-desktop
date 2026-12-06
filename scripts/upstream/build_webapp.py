#!/usr/bin/env python3
"""Build the pinned upstream web app in an isolated temporary tree."""
from __future__ import annotations
import hashlib, inspect, io, json, os, shutil, subprocess, sys, tarfile, tempfile, urllib.request
from pathlib import Path, PurePosixPath
ROOT = Path(__file__).resolve().parents[2]
PIN = ROOT / ".seventwos/upstream-pin.json"
PATCHES = ROOT / ".seventwos/patches"
MAX_TARBALL_BYTES = 200 * 1024 * 1024

def read_pin():
    pin = json.loads(PIN.read_text())
    for key in ("repository", "tag", "url", "sha256"):
        if not isinstance(pin.get(key), str) or not pin[key]:
            raise RuntimeError(f"pin field {key!r} missing")
    expected = f"https://github.com/{pin['repository']}/archive/refs/tags/{pin['tag']}.tar.gz"
    if pin["url"] != expected:
        raise RuntimeError("pin url must be the GitHub tag archive of the pinned tag")
    if len(pin["sha256"]) != 64 or any(c not in "0123456789abcdef" for c in pin["sha256"]):
        raise RuntimeError("pin sha256 must be 64 lowercase hex characters")
    return pin

def patch_series_digest():
    digest = hashlib.sha256()
    digest.update((PATCHES / "series").read_bytes())
    for line in (PATCHES / "series").read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            name = line.split(maxsplit=1)[0]
            digest.update((PATCHES / name).read_bytes())
    return digest.hexdigest()

def run(args, cwd, env=None):
    subprocess.run(args, cwd=cwd, env=env, check=True)

def _safe_extract_members(members, destination):
    destination = os.path.realpath(destination)
    for member in members:
        path = PurePosixPath(member.name)
        if member.issym() or member.islnk() or member.isdev():
            raise RuntimeError(f"upstream archive contains unsupported member type: {member.name}")
        if not member.isfile() and not member.isdir():
            raise RuntimeError(f"upstream archive contains unsupported member type: {member.name}")
        if path.is_absolute() or not path.parts or path.parts[0] in (".", "..") or ".." in path.parts:
            raise RuntimeError(f"upstream archive has an invalid member path: {member.name}")
        target = os.path.realpath(os.path.join(destination, *path.parts))
        if os.path.commonpath((destination, target)) != destination:
            raise RuntimeError(f"upstream archive member resolves outside destination: {member.name}")
    return members


def extract_archive(tar, destination):
    members = tar.getmembers()
    roots = set()
    for member in members:
        path = PurePosixPath(member.name)
        if not member.name or path.is_absolute() or not path.parts or path.parts[0] in (".", ".."):
            raise RuntimeError("upstream archive has an invalid root")
        if ".." in path.parts:
            raise RuntimeError("upstream archive has an invalid member path")
        roots.add(path.parts[0])
    if len(roots) != 1:
        raise RuntimeError("upstream archive must contain exactly one root")
    root = roots.pop()
    if "filter" in inspect.signature(tar.extractall).parameters:
        tar.extractall(destination, filter="data")
    else:
        tar.extractall(destination, members=_safe_extract_members(members, destination))
    tree = destination / root
    if not tree.is_dir():
        raise RuntimeError("upstream archive root must be a directory")
    return tree

def main():
    pin = read_pin()
    config = os.environ.get("CONFIG")
    if config not in ("seventwos.com/release", "seventwos.com/preview"):
        raise RuntimeError("CONFIG must select a supported desktop variant")
    source = ROOT / "apps/desktop" / config
    with tempfile.TemporaryDirectory(prefix="seventwos-web-") as tmp:
        temp = Path(tmp)
        req = urllib.request.Request(pin["url"], headers={"User-Agent": "seventwos-build"})
        with urllib.request.urlopen(req, timeout=300) as response:
            archive = response.read(MAX_TARBALL_BYTES + 1)
            if len(archive) > MAX_TARBALL_BYTES:
                raise RuntimeError("upstream archive exceeds size limit")
        digest = hashlib.sha256(archive).hexdigest()
        if digest != pin["sha256"]:
            raise RuntimeError(f"pinned archive SHA-256 mismatch: {digest}")
        with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as tar:
            tree = extract_archive(tar, temp)
        shutil.copytree(PATCHES, tree / ".seventwos/patches")
        run([sys.executable, str(ROOT / "scripts/upstream/apply_patches.py"), "--root", str(tree)], ROOT)
        run(["pnpm", "install", "--frozen-lockfile"], tree)
        env = {**os.environ, "VERSION": json.loads((ROOT / "apps/desktop/package.json").read_text())["version"]}
        run(["pnpm", "--dir", str(tree / "apps/web"), "build"], tree, env)
        output = ROOT / "apps/desktop/webapp.asar"
        staged = output.with_suffix(".asar.tmp")
        run(
            [
                "node",
                str(ROOT / "apps/desktop/scripts/prepare-web-bundle.ts"),
                str(tree / "apps/web/webapp"),
                str(source / "config.json"),
                str(staged),
            ],
            ROOT,
        )
        staged.replace(output)
        provenance = {"repository": pin["repository"], "tag": pin["tag"], "archiveSha256": digest, "patchSeriesSha256": patch_series_digest(), "artifact": output.name}
        (ROOT / "apps/desktop/webapp.provenance.json").write_text(json.dumps(provenance, indent=2) + "\n")
        shutil.copy2(source / "build.json", ROOT / "apps/desktop/variant.json")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
