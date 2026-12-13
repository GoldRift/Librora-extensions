#!/usr/bin/env python3
"""Build deterministic extension ZIPs and a signed index for a GitHub Release.

Stdlib only, plus the openssl CLI for ECDSA signing. No generated file is
committed: CI runs this script and uploads its output as release assets.

Usage:
  build_release.py --key private.pem --out dist [--tag v1.0.0]
                   [--generated-at-ms N] [--key-id official-1]

The tag defaults to v<newest manifest version>. Package file URLs point at
that tag's release assets. The envelope signature is JCA SHA256withECDSA
(ASN.1 DER) over the decoded payload bytes, matching the app verifier.
"""
import argparse
import base64
import hashlib
import json
import subprocess
import sys
import time
import zipfile
from pathlib import Path

FIXED_ZIP_TIME = (2020, 1, 1, 0, 0, 0)
REPO = "GoldRift/Librora-extensions"


def semver_key(version: str) -> tuple:
    parts = version.split(".")
    if len(parts) != 3 or not all(p.isdigit() for p in parts):
        raise SystemExit(f"non-semver version: {version!r}")
    return tuple(int(p) for p in parts)


def discover(root: Path):
    found = []
    for manifest_path in sorted(root.glob("*/manifest.json")):
        pkg_dir = manifest_path.parent
        if not (pkg_dir / "main.js").is_file():
            raise SystemExit(f"{pkg_dir}: missing main.js")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        source_id, version = manifest["id"], manifest["version"]
        semver_key(version)
        found.append((pkg_dir, source_id, version))
    if not found:
        raise SystemExit("no extension packages found")
    return found


def build_zip(pkg_dir: Path, out_path: Path) -> None:
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for name in sorted(["main.js", "manifest.json"]):
            info = zipfile.ZipInfo(name, date_time=FIXED_ZIP_TIME)
            info.create_system = 3
            info.external_attr = 0o644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            zf.writestr(info, (pkg_dir / name).read_bytes())


def openssl_sign(key: Path, payload: bytes) -> tuple:
    pub_der = subprocess.run(
        ["openssl", "pkey", "-in", str(key), "-pubout", "-outform", "DER"],
        check=True, capture_output=True,
    ).stdout
    with subprocess.Popen(
        ["openssl", "dgst", "-sha256", "-sign", str(key)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    ) as proc:
        signature, err = proc.communicate(payload)
        if proc.returncode != 0:
            raise SystemExit(f"openssl sign failed: {err.decode(errors='replace')}")
    return pub_der, signature


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--key", required=True, type=Path)
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent)
    ap.add_argument("--tag", default=None)
    ap.add_argument("--key-id", default="official-1")
    ap.add_argument("--generated-at-ms", type=int, default=None)
    args = ap.parse_args()

    packages = discover(args.root)
    newest = max((version for _, _, version in packages), key=semver_key)
    tag = args.tag or f"v{newest}"
    base_url = f"https://github.com/{REPO}/releases/download/{tag}"

    args.out.mkdir(parents=True, exist_ok=True)
    sources = []
    for pkg_dir, source_id, version in sorted(packages, key=lambda p: p[1]):
        filename = f"{source_id}-{version}.librora-source.zip"
        out_path = args.out / filename
        build_zip(pkg_dir, out_path)
        data = out_path.read_bytes()
        sources.append({
            "id": source_id,
            "version": version,
            "file": {
                "url": f"{base_url}/{filename}",
                "size": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
            },
        })
        print(f"{filename} {len(data)} {sources[-1]['file']['sha256']}")

    payload = {
        "generatedAt": args.generated_at_ms or int(time.time() * 1000),
        "sources": sources,
        "disabled": [],
    }
    payload_bytes = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    pub_der, signature = openssl_sign(args.key, payload_bytes)
    envelope = {
        "payload": base64.b64encode(payload_bytes).decode("ascii"),
        "keyId": args.key_id,
        "signature": base64.b64encode(signature).decode("ascii"),
        "publicKey": base64.b64encode(pub_der).decode("ascii"),
    }
    (args.out / "index.json").write_text(
        json.dumps(envelope, separators=(",", ":")) + "\n", encoding="utf-8")

    fingerprint = hashlib.sha256(pub_der).hexdigest()
    print(f"tag={tag}")
    print(f"fingerprint={fingerprint}")
    print(f"index={args.out / 'index.json'}")
    github_output = __import__("os").environ.get("GITHUB_OUTPUT")
    if github_output:
        with open(github_output, "a", encoding="utf-8") as fh:
            fh.write(f"tag={tag}\nfingerprint={fingerprint}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
