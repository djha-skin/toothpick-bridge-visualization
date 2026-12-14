#!/usr/bin/env python3
"""Stage a commit's static Bridge Lab assets in an existing Pages checkout."""
import argparse
import re
import subprocess
import tempfile
from pathlib import Path, PurePosixPath


def git(*args):
    return subprocess.check_output(("git", *args))


def write_index(destination, index):
    # Keep the old shell usable if staging is interrupted.
    with tempfile.NamedTemporaryFile(dir=destination, delete=False) as temp:
        temp.write(index)
        staged = Path(temp.name)
    try:
        staged.chmod(0o644)
        staged.replace(destination / "index.html")
    finally:
        staged.unlink(missing_ok=True)


def stage(ref, destination):
    commit = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").decode().strip()
    assets = {}
    for entry in git("ls-tree", "--full-tree", "-rz", commit, "--", "favicon.svg", "styles.css", "src").split(b"\0"):
        if not entry:
            continue
        spec, raw_path = entry.split(b"\t", 1)
        mode, kind, oid = spec.decode().split()
        path = PurePosixPath(raw_path.decode())
        if mode not in {"100644", "100755"} or kind != "blob" or ".." in path.parts:
            raise ValueError(f"Unexpected asset type or path: {path}")
        assets[path] = git("cat-file", "blob", oid)
    index = git("show", f"{commit}:index.html").decode()
    version_path = f"releases/{commit}"
    for attribute, name in (("href", "favicon.svg"), ("href", "styles.css"), ("src", "src/main.mjs")):
        if PurePosixPath(name) not in assets:
            raise ValueError(f"Required asset missing: {name}")
        pattern = rf'({attribute}=)(["\'])(?:\./)?{re.escape(name)}\2'
        index, count = re.subn(pattern, lambda m: f"{m[1]}{m[2]}./{version_path}/{name}{m[2]}", index)
        if count != 1:
            raise ValueError(f"Expected one relative reference to {name} in index.html")
    index, count = re.subn(r"<html(?=\s|>)", f'<html data-build="{commit}"', index)
    if count != 1:
        raise ValueError("Expected one HTML root")
    if not destination.is_dir():
        raise ValueError("Destination must be an existing Pages checkout or staging directory")
    releases = destination / "releases"
    releases.mkdir(exist_ok=True)
    release = releases / commit
    if release.exists():
        current = {PurePosixPath(p.relative_to(release)): p.read_bytes()
                   for p in release.rglob("*") if p.is_file()}
        if current != assets:
            raise ValueError(f"Existing release differs from commit {commit}; refusing to rewrite it")
    else:
        with tempfile.TemporaryDirectory(dir=releases) as temp:
            prepared = Path(temp) / commit
            for name, body in assets.items():
                target = prepared / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(body)
            prepared.rename(release)
    (destination / ".nojekyll").touch()
    write_index(destination, index.encode())
    return commit


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ref", help="commit or ref in the source checkout")
    parser.add_argument("destination", type=Path, help="existing gh-pages worktree or staging directory")
    args = parser.parse_args()
    print(stage(args.ref, args.destination))
