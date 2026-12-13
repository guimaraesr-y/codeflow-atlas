"""Generate a local WinGet singleton manifest; does not upload or publish."""
import argparse
import hashlib
import json
from pathlib import Path
import re
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent

def main(args):
    version = json.loads((ROOT / "package.json").read_text())["version"]
    expected = f"CodeFlowAtlas-Setup-{version}-win-x64.exe"
    if args.installer.name != expected or not args.installer.is_file():
        raise ValueError("Expected built installer: " + expected)
    url = urlparse(args.url)
    if url.scheme != "https" or not url.hostname or url.username or url.password or url.query or url.fragment:
        raise ValueError("Use a stable HTTPS release asset URL without credentials or query strings")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9-]*)+", args.identifier):
        raise ValueError("Package identifier must have Publisher.Package format")
    if not args.publisher.strip() or not args.license.strip():
        raise ValueError("Supply approved publisher and license")
    with args.installer.open("rb") as f:
        if f.read(2) != b"MZ":
            raise ValueError("Installer must be a Windows executable")
    sha = hashlib.sha256(args.installer.read_bytes()).hexdigest().upper()
    def q(value):
        return json.dumps(value, ensure_ascii=True)
    content = (
        "# Local candidate; validate against WinGet before publishing.\n"
        "PackageIdentifier: " + q(args.identifier) + "\n"
        "PackageVersion: " + q(version) + "\n"
        "PackageLocale: en-US\n"
        "Publisher: " + q(args.publisher) + "\n"
        "PackageName: CodeFlow Atlas\n"
        "License: " + q(args.license) + "\n"
        "ShortDescription: Local static code flow explorer for JavaScript, TypeScript and Python\n"
        "InstallerType: inno\n"
        "Scope: user\n"
        "Installers:\n"
        "- Architecture: x64\n"
        "  InstallerUrl: " + q(args.url) + "\n"
        "  InstallerSha256: " + sha + "\n"
        "ManifestType: singleton\n"
        "ManifestVersion: 1.6.0\n"
    )
    with args.output.open("x", encoding="utf-8", newline="\n") as out:
        out.write(content)
    print(str(args.output))

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--installer", type=Path, required=True)
    parser.add_argument("--url", required=True)
    parser.add_argument("--identifier", required=True)
    parser.add_argument("--publisher", required=True)
    parser.add_argument("--license", required=True)
    parser.add_argument("--output", type=Path, required=True)
    main(parser.parse_args())
