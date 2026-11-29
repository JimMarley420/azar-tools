"""Canonical names for the Windows distributions and their release assets."""
import json
from pathlib import Path
import re

ARCHITECTURES = json.loads((Path(__file__).resolve().parents[1] / "Installer/architectures.json").read_text())
LEGACY = "x64"
EXTENSION = re.compile(r"AzarRemote-Extension-[0-9]+\.[0-9]+\.[0-9]+\.zip")


def installer_name(version, architecture):
    return f"AzarRemote-{version}-Setup{ARCHITECTURES[architecture]['suffix']}.exe"


def manifest_name(channel, architecture, state=""):
    return channel + ARCHITECTURES[architecture]["suffix"] + state + ".json"


def installer_assets(version, architectures):
    return {installer_name(version, arch) + extension for arch in architectures for extension in ("", ".sha256")}


def manifest_assets(channel, architectures):
    return {manifest_name(channel, arch) for arch in architectures}


def bundled_extension_names(names):
    packages = [name for name in names if EXTENSION.fullmatch(name)]
    if len(packages) != 1:
        raise ValueError("Expected one bundled browser extension")
    return {packages[0], packages[0] + ".sha256"}
