"""Build an install ZIP from committed files and check it before replacing the last one."""
import gzip
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
base = "custom_components/hazimuth/"
target = root / "hazimuth.zip"


def git(*args):
    return subprocess.check_output(["git", *args], cwd=root)


def verify(archive):
    """Keep a missing module, stale asset version or incomplete map out of releases."""
    names = set(archive.namelist())
    if len(names) != len(archive.namelist()) or archive.testzip():
        raise ValueError("Duplicate or corrupt file in the install ZIP")
    for name in names:
        if not name.startswith("hazimuth/") or ".." in name.split("/"):
            raise ValueError(f"Unexpected install path {name}")

    def read(name):
        return archive.read("hazimuth/" + name)

    manifest = json.loads(read("manifest.json"))
    version = manifest["version"]
    if manifest["domain"] != "hazimuth" or not read("LICENSE"):
        raise ValueError("Incorrect domain or missing license")
    resource = f'"/hazimuth/loader.js?v={version}"'
    if resource not in read("__init__.py").decode():
        raise ValueError("Update the dashboard resource to match the manifest version")
    for name in ("config_flow.py", "translations/en.json"):
        read(name)
    for name in ("loader.js", "hazimuth-card.js", "alerts.js", "airports.js", "atlas.js", "draw.js",
                 "feeds.js", "hrrr.js", "maps.js", "model.js", "noaa.js", "ui.js",
                 "zones.js", "radar.css", "national-map.json", "detail-map.json",
                 "atlas/NOTICE.txt"):
        read("frontend/" + name)

    def block(name):
        return json.loads(gzip.decompress(read("frontend/" + name + ".bin")))

    groups = {
        "atlas": json.loads(read("frontend/atlas/index.json")),
        "atlas/labels": block("atlas/labels/cities")["regions"],
        "airports": block("airports/index")["regions"],
        "zones": block("zones/index"),
    }
    for folder, keys in groups.items():
        if not keys:
            raise ValueError(f"Empty data index for {folder}")
        for key in keys:
            data = block(f"{folder}/{key}")
            if folder == "zones" and set(keys[key]) != set(data["zones"]):
                raise ValueError(f"Zone index mismatch for {key}")
    return version


def build(revision="HEAD"):
    files = git("ls-tree", "-r", "--name-only", revision, "--", base, "LICENSE")
    with TemporaryDirectory(dir=root) as temp:
        candidate = Path(temp) / target.name
        with ZipFile(candidate, "w") as archive:
            for path in files.decode().splitlines():
                name = "hazimuth/LICENSE" if path == "LICENSE" else path.removeprefix("custom_components/")
                info = ZipInfo(name)
                info.external_attr = 0o100644 << 16
                archive.writestr(info, git("show", revision + ":" + path), compress_type=ZIP_DEFLATED)
        with ZipFile(candidate) as archive:
            version = verify(archive)
        candidate.replace(target)
    print("Built", target.name, version, target.stat().st_size, "bytes")


if __name__ == "__main__":
    if git("status", "--porcelain", "--untracked-files=all", "--", base, "LICENSE"):
        raise SystemExit("Commit the component and license before packaging")
    build()
