"""Authenticated ownership and expected assets of an unpublished CI release."""
import base64
import hashlib
import json
import os
import binascii
import re
import subprocess

from check_pr import REPO
from windows_distribution import (
    ARCHITECTURES, CHECKSUMS, LEGACY, bundled_extension_names, compact_installer_assets,
    installer_assets, manifest_assets,
)

MARKER = "\n\n<!-- azarremote-ci-draft-v1:"
DOMAIN = b"AzarRemote CI release draft v1\n"
MAX_PROOF = 8192
SIGN = """const c=require('node:crypto'),f=require('node:fs');
const key=c.createPrivateKey(f.readFileSync(process.argv[1]));
process.stdout.write(c.sign('sha256',f.readFileSync(0),{key,padding:c.constants.RSA_PKCS1_PSS_PADDING,saltLength:32}).toString('base64'));"""
VERIFY = """const c=require('node:crypto'),f=require('node:fs');
const key=c.createPublicKey({key:Buffer.from(process.argv[1],'base64'),format:'der',type:'spki'});
if(!c.verify('sha256',f.readFileSync(0),{key,padding:c.constants.RSA_PKCS1_PSS_PADDING,saltLength:32},Buffer.from(process.argv[2],'base64')))process.exit(1);"""


def payload(repo, tag, sha, name, notes, expected):
    return json.dumps({"repo": repo, "tag": tag, "sha": sha, "name": name,
                       "notes": hashlib.sha256(notes.encode("utf-8")).hexdigest(),
                       "assets": expected}, sort_keys=True, separators=(",", ":")).encode("utf-8")


def crypto_env():
    return {k: v for k, v in os.environ.items()
            if k not in ("UPDATE_SIGNING_KEY_B64", "RELEASE_PUBLISH_TOKEN", "PR_METADATA_TOKEN")}


def marked_body(repo, data, name, notes, assets, key):
    expected = {filename: info for filename, (_, info) in assets.items()}
    raw = payload(repo, data["tag"], data["sha"], name, notes, expected)
    if len(raw) > MAX_PROOF or MARKER in notes:
        raise ValueError("Invalid draft receipt")
    signature = subprocess.check_output(["node", "-e", SIGN, str(key)],
                                        input=DOMAIN + raw, env=crypto_env(), timeout=10).decode("ascii")
    return notes + MARKER + base64.b64encode(raw).decode("ascii") + "." + signature + " -->"


def expected_assets_match(assets, expected):
    if not isinstance(expected, dict) or not 0 < len(expected) <= 14:
        return False
    for name, info in expected.items():
        if (not re.fullmatch(r"[A-Za-z0-9._-]{1,128}", name) or
                not isinstance(info, dict) or set(info) != {"size", "sha256"} or
                type(info["size"]) is not int or not 0 < info["size"] <= 512 * 1024 * 1024 or
                not re.fullmatch(r"[0-9a-f]{64}", info["sha256"])):
            return False
    seen = set()
    for asset in assets:
        name = asset["name"]
        if name in seen or name not in expected:
            return False
        seen.add(name)
        info = expected[name]
        if asset.get("state") == "starter" and asset.get("size") == 0 and asset.get("digest") is None:
            continue
        if (asset.get("state") != "uploaded" or asset.get("size") != info["size"] or
                asset.get("digest") != "sha256:" + info["sha256"]):
            return False
    return True


def complete_windows_assets(tag, names, *, compact=False):
    if compact:
        required = compact_installer_assets(tag[1:], ARCHITECTURES)
    else:
        required = installer_assets(tag[1:], ARCHITECTURES) | bundled_extension_names(names)
    required |= manifest_assets("preview", ARCHITECTURES)
    return names in (required, required | manifest_assets("stable", ARCHITECTURES))


def recoverable_draft(release):
    if release.get("draft") is not True or release.get("prerelease") is not True:
        return False
    body = release.get("body") or ""
    if not isinstance(body, str):
        return False
    notes, marker, proof = body.rpartition(MARKER)
    if not marker or len(proof) > 2 * MAX_PROOF or not proof.endswith(" -->"):
        return False
    try:
        encoded, signature = proof[:-4].split(".")
        raw = base64.b64decode(encoded, validate=True)
        if len(raw) > MAX_PROOF or not re.fullmatch(r"[A-Za-z0-9+/=]{1,1024}", signature):
            return False
        receipt = json.loads(raw)
        tag, sha, name = release["tag_name"], release["target_commitish"], release["name"]
        if (not re.fullmatch(r"(?:v|extension-v)[0-9]+\.[0-9]+\.[0-9]+", tag) or
                not re.fullmatch(r"[0-9a-f]{40}", sha) or
                raw != payload(REPO, tag, sha, name, notes, receipt["assets"]) or
                not expected_assets_match(release["assets"], receipt["assets"])):
            return False
        names = set(receipt["assets"])
        if tag.startswith("v") and names & installer_assets(tag[1:], set(ARCHITECTURES) - {LEGACY}):
            if not complete_windows_assets(tag, names, compact=CHECKSUMS in names):
                return False
        public = os.environ.get("V2UpdatePublicKey", "")
        if not public:
            return False
        result = subprocess.run(["node", "-e", VERIFY, public, signature], input=DOMAIN + raw,
                                env=crypto_env(), capture_output=True, timeout=10)
        return result.returncode == 0
    except (ValueError, KeyError, TypeError, OSError, binascii.Error, subprocess.TimeoutExpired):
        return False
