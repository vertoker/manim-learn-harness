"""Package the portable build according to LearnHarness catalog archive limits."""

import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
EXPECTED = {"manifest.json", "main.js", "backend.cjs", "python-runtime.cjs", "renderer.py", "scene-guide.md", "preview.json", "runtime.json"}


def package():
    manifest = json.loads((DIST / "manifest.json").read_text(encoding="utf-8"))
    if json.loads((DIST / "runtime.json").read_text(encoding="utf-8")) != {}:
        raise ValueError("Build the portable release before packaging; local paths must not be distributed.")
    files = sorted(DIST.iterdir())
    if {file.name for file in files} != EXPECTED or any(not f.is_file() or f.is_symlink() for f in files):
        raise ValueError("Unexpected entries in built plugin")
    output = ROOT / "release" / f'{manifest["id"]}-{manifest["version"]}.zip'
    output.parent.mkdir(exist_ok=True)
    with ZipFile(output, "w", compression=ZIP_DEFLATED, allowZip64=False) as archive:
        for file in files:
            archive.write(file, file.name)
    with ZipFile(output) as archive:
        entries = archive.infolist()
        assert archive.testzip() is None
        assert len(entries) == len(EXPECTED)
        assert {entry.filename for entry in entries} == EXPECTED
        assert sum(entry.file_size for entry in entries) <= 48 * 1024**2
        assert all(0 < entry.file_size <= 16 * 1024**2 for entry in entries)
        assert archive.getinfo("manifest.json").file_size <= 32 * 1024
        assert json.loads(archive.read("manifest.json")) == manifest
        assert json.loads(archive.read("runtime.json")) == {}
        assert output.stat().st_size <= 16 * 1024**2
    print(output)


if __name__ == "__main__":
    package()
