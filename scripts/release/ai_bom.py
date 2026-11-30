#!/usr/bin/env python3
"""Write ai-compliance/ai-bom.cdx.json (CycloneDX 1.6 ML-BOM) and ai-compliance/ai-bom.spdx.json (SPDX 3.0.1 AI profile).

    python3 scripts/release/ai_bom.py                 write both files
    python3 scripts/release/ai_bom.py --check         exit 1 if the committed files differ from what would be written
    python3 scripts/release/ai_bom.py --date 2026-11-08   date a change (default: today, UTC)

Every fact that can change comes from the app itself, read the way the app defines it:
  - the mentor model catalog, from app/src-tauri/src/mentor/model.rs (name, maker, licence, file, URL, SHA-256, size);
  - the embedding model's pinned revision and file digests, from app/scripts/fetch-embedder.py;
  - the llama.cpp release the app is built and tested with, from app/scripts/fetch-sidecar.py;
  - the app's version, from app/src-tauri/tauri.conf.json, and the embedder's runtime (candle), from app/src-tauri/Cargo.lock;
  - the licences of the bundled programs, from app/licenses/bundled.json.
The descriptive text (intended use, limits) is fixed in this file. A model added to the catalog without a description
here stops the generator, so a new model cannot ship without one.

The date in each file is kept while nothing else changes, so --check never fails because a day went by. Standard
library only: the CI job that runs scripts/release/test_*.py runs the check through test_ai_bom.py.
"""
from __future__ import annotations

import argparse
import copy
import datetime
import hashlib
import json
import pathlib
import re
import sys
import uuid

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT_DIR = "ai-compliance"
CDX_NAME = "ai-bom.cdx.json"
SPDX_NAME = "ai-bom.spdx.json"

ORG = "Crystal Warden Labs"
REPO_URL = "https://github.com/crystal-warden/Journeyman"
TOOL_NAME = "scripts/release/ai_bom.py"
SPDX_BASE = REPO_URL + "/blob/main/ai-compliance/" + SPDX_NAME + "#"

# The frameworks the assessment files in this folder read the product against. Our own assessment, not certification.
FRAMEWORKS = [
    "EU AI Act, Regulation (EU) 2024/1689, Article 50 (assessed, not certified)",
    "California AI Transparency Act, Bus. & Prof. Code 22757 and following (assessed, not certified)",
    "California AB 2013, Civil Code 3110 and 3111 (assessed, not certified)",
    "Texas Responsible AI Governance Act, HB 149 (assessed, not certified)",
    "Colorado SB 26-189 and HB26-1263 (assessed, not certified)",
    "Utah Code chapter 13-77 (assessed, not certified)",
]

# What each model is for in Journeyman, written once. The facts that belong to a model come from the catalog.
MENTOR_INTENDED_USE = [
    "Answers a reader's questions about the reading on screen, their own code and their terminal output, with hints "
    "and questions rather than finished solutions, on the reader's own computer.",
]
MENTOR_OUT_OF_SCOPE = [
    "Grading, scoring, admission, certification or any other decision about a person. Nothing in the app reads the "
    "model's answer as a result.",
    "Companionship, emotional support, or health, legal or mental-health advice.",
    "Conversation outside programming and the reading. The app's topic gate refuses it.",
    "Any use as a hosted service. The app runs the model on 127.0.0.1 only.",
]
MENTOR_LIMITS = [
    "A small language model can be wrong. The app's first message says so and tells the reader to check answers "
    "against the text and what their code does.",
    "Without the app's checks a model of this size breaks some of the mentor's rules (it writes finished code, "
    "assigns work, claims a name or feelings). The app adds a topic gate and answer checks for that reason.",
    "The mentor does not remember earlier sessions. The chat is not kept between runs.",
]
MENTOR_ETHICS = [
    {
        "name": "A reader may take the mentor for a person",
        "mitigationStrategy": "The panel's first message says it is an AI, every answer carries an AI-generated "
        "badge, and the header shows a standing AI-disclosure chip. Answers are marked in machine-readable form "
        "and carry a word watermark.",
    },
    {
        "name": "A reader in distress may talk to the mentor",
        "mitigationStrategy": "A fixed rule stops the exchange and shows a referral (988 in the US). The reply says "
        "the mentor is not a counselor, therapist or mental health professional.",
    },
]

# Per catalog id: what the generator cannot read from the catalog. The upstream repository is the maker's own.
MODEL_FACTS = {
    "qwen3-4b-instruct-2507-q4km": {
        "version": "Instruct-2507, Q4_K_M quantization",
        "upstream": "Qwen/Qwen3-4B-Instruct-2507",
        "converter": "bartowski",
        "conversion": "Converted to GGUF and quantized to Q4_K_M by bartowski from Qwen's released weights. "
        "A modified form of the released weights, under the same licence.",
        "role": "The model that serves the mentor on most computers (the recommended model of the middle and "
        "full device tiers).",
        "supplier_url": "https://huggingface.co/bartowski",
    },
    "gemma-4-31b-it-qat-q4_0": {
        "version": "31B instruction-tuned, Q4_0 quantization-aware-trained build",
        "upstream": "google/gemma-4-31B-it",
        "converter": "Google DeepMind",
        "conversion": "Google's own quantization-aware-trained 4-bit GGUF build.",
        "role": "Offered on devices with 24 GB or more of dedicated graphics memory.",
        "supplier_url": "https://huggingface.co/google",
    },
    "olmo-3-7b-instruct-q4km": {
        "version": "7B Instruct, Q4_K_M quantization",
        "upstream": "allenai/Olmo-3-7B-Instruct",
        "converter": "LM Studio",
        "conversion": "Converted to GGUF and quantized to Q4_K_M by LM Studio (lmstudio-community) from Ai2's "
        "released weights, a modified form under the same licence. Journeyman also ships Ai2's chat template for it "
        "with two edits that make it load in llama-server.",
        "role": "Offered as an alternative where a device has room for it, never the default.",
        "supplier_url": "https://huggingface.co/lmstudio-community",
    },
}

EMBEDDER_FACTS = {
    "name": "bge-small-en-v1.5",
    "maker": "BAAI (Beijing Academy of Artificial Intelligence)",
    "intended_use": [
        "Turns the pack's reading and a reader's question into vectors so the app can find the passage that matches "
        "the question and judge whether the question is about the reading. It writes no text.",
    ],
    "out_of_scope": [
        "Any decision about a person.",
        "Languages other than English (the model is English).",
        "Any use outside the app's retrieval and scope checks.",
    ],
    "limits": [
        "A match is a similarity score, not a fact. A displayed passage means the answer was drawn from it, not that "
        "the answer is correct.",
        "Input is cut at the model's 512-position limit.",
        "Run in 32-bit floating point, because the app's measured thresholds are defined against those vectors.",
    ],
}


# ---------------------------------------------------------------------------------------------- reading the app

def _read(rel: str) -> str:
    return (ROOT / rel).read_text(encoding="utf-8")


def _rust_str(raw: str) -> str:
    """The value of a Rust string literal, as the app's catalog writes them (plain text and \\" and \\\\ only)."""
    return raw[1:-1].replace('\\"', '"').replace("\\\\", "\\")


def read_catalog(rust_source: str | None = None) -> list[dict]:
    """The MENTOR_MODELS array of app/src-tauri/src/mentor/model.rs, resolved to plain values."""
    src = rust_source if rust_source is not None else _read("app/src-tauri/src/mentor/model.rs")
    consts = {m.group(1): _rust_str(m.group(2)) for m in re.finditer(r'^const (\w+): &str = ("(?:[^"\\]|\\.)*");', src, re.M)}
    start = src.index("pub const MENTOR_MODELS")
    body = src[start:]
    body = body[body.index("&[\n") :]
    body = body[: body.index("\n];")]
    models = []
    for block in re.split(r"^\s*MentorModel \{", body, flags=re.M)[1:]:
        fields = {}
        for key in ("id", "name", "maker", "license", "params_b", "file", "url", "sha256", "min_discrete_vram_gb",
                    "approx_bytes", "training_data", "docs_url", "alternative"):
            m = re.search(r'^\s*' + key + r':\s*("(?:[^"\\]|\\.)*"|[A-Za-z_][\w]*|[\d_.]+),\s*$', block, re.M)
            if not m:
                raise SystemExit(f"model.rs: no `{key}` in a MentorModel block; update ai_bom.py to the catalog's new shape")
            v = m.group(1)
            if v.startswith('"'):
                fields[key] = _rust_str(v)
            elif v in ("true", "false"):
                fields[key] = v == "true"
            elif re.fullmatch(r"[\d_.]+", v):
                fields[key] = float(v.replace("_", "")) if "." in v else int(v.replace("_", ""))
            else:
                if v not in consts:
                    raise SystemExit(f"model.rs: `{key}: {v}` names a constant this script cannot read")
                fields[key] = consts[v]
        models.append(fields)
    if not models:
        raise SystemExit("model.rs: no MentorModel entries found")
    return models


def split_hf_url(url: str) -> tuple[str, str, str]:
    """(repo, revision, file) of a https://huggingface.co/<org>/<repo>/resolve/<revision>/<file> URL."""
    m = re.fullmatch(r"https://huggingface\.co/([^/]+/[^/]+)/resolve/([^/]+)/(.+)", url)
    if not m:
        raise SystemExit(f"not a Hugging Face file URL: {url}")
    return m.group(1), m.group(2), m.group(3)


def _py_assign(source: str, name: str):
    """The literal assigned to a top-level `name` in a Python file, without running the file."""
    import ast
    for node in ast.parse(source).body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == name for t in node.targets):
            return ast.literal_eval(node.value)
    raise SystemExit(f"no top-level {name} found")


def read_embedder() -> dict:
    src = _read("app/scripts/fetch-embedder.py")
    return {"repo": _py_assign(src, "REPO"), "revision": _py_assign(src, "REVISION"), "files": _py_assign(src, "FILES")}


def read_llama_tag() -> str:
    m = re.search(r'"--tag",\s*default="(b\d+)"', _read("app/scripts/fetch-sidecar.py"))
    if not m:
        raise SystemExit("fetch-sidecar.py: no pinned --tag default found")
    return m.group(1)


def read_app_version() -> str:
    return json.loads(_read("app/src-tauri/tauri.conf.json"))["version"]


def read_candle() -> tuple[str, str]:
    """(version, licence expression) of candle-transformers, the runtime the embedder runs in."""
    lock = _read("app/src-tauri/Cargo.lock")
    m = re.search(r'name = "candle-transformers"\nversion = "([^"]+)"', lock)
    if not m:
        raise SystemExit("Cargo.lock: no candle-transformers")
    version = m.group(1)
    cache = json.loads(_read("app/licenses/crate-license-cache.json"))
    return version, cache.get(f"candle-transformers@{version}", "NOASSERTION")


def read_bundled_license(name_prefix: str) -> str:
    for entry in json.loads(_read("app/licenses/bundled.json"))["bundled"]:
        if entry["name"].startswith(name_prefix):
            return entry["license"]
    raise SystemExit(f"bundled.json: no entry starting {name_prefix!r}")


def facts_for(model: dict) -> dict:
    if model["id"] not in MODEL_FACTS:
        raise SystemExit(f"catalog model {model['id']!r} has no description in ai_bom.py MODEL_FACTS; add one before shipping it")
    return MODEL_FACTS[model["id"]]


# ---------------------------------------------------------------------------------------------- CycloneDX

def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def cyclonedx(timestamp: str) -> dict:
    catalog = read_catalog()
    emb = read_embedder()
    llama = read_llama_tag()
    version = read_app_version()
    candle_v, candle_lic = read_candle()

    llama_ref = "llama.cpp-" + llama
    candle_ref = "candle-transformers-" + candle_v
    components = [
        {
            "type": "application",
            "bom-ref": llama_ref,
            "name": "llama.cpp (llama-server)",
            "version": llama,
            "description": "The runtime that serves the mentor model. The app starts it on 127.0.0.1 with a launch key. "
            "Fetched at build time and bundled in the app, never fetched at run time.",
            "supplier": {"name": "ggml-org", "url": ["https://github.com/ggml-org"]},
            "scope": "required",
            "licenses": [{"license": {"id": read_bundled_license("llama.cpp"), "acknowledgement": "declared"}}],
            "purl": f"pkg:github/ggml-org/llama.cpp@{llama}",
            "externalReferences": [
                {"type": "vcs", "url": "https://github.com/ggml-org/llama.cpp"},
                {"type": "distribution", "url": f"https://github.com/ggml-org/llama.cpp/releases/tag/{llama}"},
            ],
            "properties": [
                {"name": "journeyman:integrity", "value": "Verified at fetch time against the SHA-256 GitHub publishes "
                 "for the release asset (app/scripts/fetch-sidecar.py, verify_or_die). Not pinned in the repository."},
                {"name": "journeyman:pinned-in", "value": "app/scripts/fetch-sidecar.py"},
            ],
        },
        {
            "type": "library",
            "bom-ref": candle_ref,
            "name": "candle-transformers",
            "version": candle_v,
            "description": "The Rust runtime the embedding model runs in, inside the app's own process, in 32-bit floating point.",
            "scope": "required",
            "licenses": [{"expression": candle_lic}] if candle_lic != "NOASSERTION" else [],
            "purl": f"pkg:cargo/candle-transformers@{candle_v}",
            "properties": [{"name": "journeyman:pinned-in", "value": "app/src-tauri/Cargo.lock"}],
        },
    ]
    if components[1]["licenses"] == []:
        del components[1]["licenses"]

    model_refs = []
    for m in catalog:
        f = facts_for(m)
        repo, revision, fname = split_hf_url(m["url"])
        ref = "model-" + m["id"]
        model_refs.append(ref)
        upstream_url = "https://huggingface.co/" + f["upstream"]
        components.append({
            "type": "machine-learning-model",
            "bom-ref": ref,
            "author": m["maker"],
            "supplier": {"name": f["converter"], "url": [f["supplier_url"]]},
            "name": m["name"],
            "version": f["version"],
            "description": f"{f['role']} {f['conversion']}",
            "scope": "optional",
            "hashes": [{"alg": "SHA-256", "content": m["sha256"]}],
            "licenses": [{"license": {"id": m["license"], "acknowledgement": "declared"}}],
            "purl": f"pkg:huggingface/{repo}?file_name={fname}",
            "externalReferences": [
                {"type": "website", "url": upstream_url, "comment": "The maker's model page."},
                {"type": "documentation", "url": m["docs_url"], "comment": "The maker's documentation of the training data."},
                {"type": "distribution", "url": m["url"], "hashes": [{"alg": "SHA-256", "content": m["sha256"]}],
                 "comment": "The file the app downloads, only when the reader asks, and checks against this digest."},
            ],
            "modelCard": {
                "bom-ref": "modelcard-" + m["id"],
                "modelParameters": {
                    "task": "Text generation: answering a reader's question about programming and the reading",
                    "architectureFamily": "transformer",
                    "modelArchitecture": f"Decoder-only transformer language model, about {m['params_b']:g} billion "
                    "parameters, 4-bit quantized, served as a GGUF file by llama.cpp. The maker's model card has the details.",
                    "inputs": [{"format": "Chat messages (system, user and assistant text) with the reading on screen, the "
                                          "reader's open file and their terminal output as context"}],
                    "outputs": [{"format": "Text (Markdown)"}],
                },
                "considerations": {
                    "users": ["People reading about programming who turned the mentor on and downloaded it, on their own computer"],
                    "useCases": MENTOR_INTENDED_USE,
                    "technicalLimitations": MENTOR_LIMITS + [
                        "Training data: " + m["training_data"],
                    ],
                    "ethicalConsiderations": MENTOR_ETHICS,
                },
            },
            "pedigree": {
                "ancestors": [{
                    "type": "machine-learning-model",
                    "name": f["upstream"].split("/")[1],
                    "supplier": {"name": m["maker"]},
                    "licenses": [{"license": {"id": m["license"], "acknowledgement": "declared"}}],
                    "purl": f"pkg:huggingface/{f['upstream']}",
                    "externalReferences": [{"type": "website", "url": upstream_url}],
                }],
                "notes": f["conversion"],
            },
            "properties": [
                {"name": "journeyman:file-name", "value": m["file"]},
                {"name": "journeyman:file-bytes", "value": str(m["approx_bytes"])},
                {"name": "journeyman:revision", "value": "Not pinned. The download URL names the repository's main "
                 "branch, and the SHA-256 above pins the content."},
                {"name": "journeyman:minimum-dedicated-graphics-memory-gb", "value": f"{m['min_discrete_vram_gb']:g}"},
                {"name": "journeyman:offered-as-alternative", "value": "true" if m["alternative"] else "false"},
                {"name": "journeyman:pinned-in", "value": "app/src-tauri/src/mentor/model.rs"},
            ],
        })

    files = [
        {
            "type": "file",
            "bom-ref": f"embedder-file-{_slug(name)}",
            "name": name,
            "version": emb["revision"],
            "hashes": [{"alg": "SHA-256", "content": digest}],
        }
        for name, digest in emb["files"].items()
    ]
    emb_ref = "model-bge-small-en-v1.5"
    emb_url = "https://huggingface.co/" + emb["repo"]
    components.append({
        "type": "machine-learning-model",
        "bom-ref": emb_ref,
        "author": EMBEDDER_FACTS["maker"],
        "name": EMBEDDER_FACTS["name"],
        "version": emb["revision"],
        "description": "The embedding model that searches the pack's reading. Bundled in the app.",
        "scope": "required",
        "hashes": [{"alg": "SHA-256", "content": emb["files"]["model.safetensors"]}],
        "licenses": [{"license": {"id": read_bundled_license("bge-small"), "acknowledgement": "declared"}}],
        "purl": f"pkg:huggingface/{emb['repo']}@{emb['revision']}",
        "externalReferences": [
            {"type": "website", "url": emb_url, "comment": "The maker's model page."},
            {"type": "distribution", "url": f"{emb_url}/tree/{emb['revision']}",
             "comment": "The pinned revision. The app's fetch script downloads three files from it and checks each digest."},
        ],
        "components": files,
        "modelCard": {
            "bom-ref": "modelcard-bge-small-en-v1.5",
            "modelParameters": {
                "task": "Text embedding for passage retrieval and topic scoring",
                "architectureFamily": "BERT",
                "modelArchitecture": "BERT encoder (candle BertModel) with CLS-token pooling and L2 normalisation, "
                "384-dimensional vectors, 512 input positions, 32-bit floating point",
                "inputs": [{"format": "Text, English, cut at 512 positions; queries carry bge's retrieval instruction prefix"}],
                "outputs": [{"format": "384 floating-point numbers per text"}],
            },
            "considerations": {
                "users": ["The app itself. No person talks to this model."],
                "useCases": EMBEDDER_FACTS["intended_use"],
                "technicalLimitations": EMBEDDER_FACTS["limits"] + EMBEDDER_FACTS["out_of_scope"],
                "ethicalConsiderations": [{
                    "name": "The model writes no text and makes no decision about a person",
                    "mitigationStrategy": "Its output is a similarity score used to pick a passage and to flag a question "
                    "as outside the reading. The mentor's topic gate and answer checks do not depend on it.",
                }],
            },
        },
        "properties": [{"name": "journeyman:pinned-in", "value": "app/scripts/fetch-embedder.py"}],
    })

    app_ref = "journeyman-" + version
    bom = {
        "$schema": "http://cyclonedx.org/schema/bom-1.6.schema.json",
        "bomFormat": "CycloneDX",
        "specVersion": "1.6",
        "version": 1,
        "metadata": {
            "timestamp": timestamp,
            "tools": {"components": [{"type": "application", "name": TOOL_NAME, "author": ORG,
                                      "description": "Writes this file from the app's model catalog."}]},
            "component": {
                "type": "application",
                "bom-ref": app_ref,
                "name": "Journeyman",
                "version": version,
                "description": "An offline desktop app for learning to program, with an optional local AI mentor.",
                "supplier": {"name": ORG},
                "licenses": [{"license": {"id": "Apache-2.0", "acknowledgement": "declared"}}],
                "externalReferences": [{"type": "vcs", "url": REPO_URL}],
            },
            "properties": [
                {"name": "journeyman:assessment", "value": "Our own assessment, not legal advice. See ai-compliance/eu-ai-act.md."},
            ],
        },
        "components": components,
        "dependencies": [
            {"ref": app_ref, "dependsOn": [llama_ref, candle_ref, emb_ref] + model_refs},
            {"ref": emb_ref, "dependsOn": [candle_ref]},
            *[{"ref": r, "dependsOn": [llama_ref]} for r in model_refs],
            {"ref": llama_ref, "dependsOn": []},
            {"ref": candle_ref, "dependsOn": []},
        ],
    }
    # A serial number that follows the content: it changes when the BOM does, and only then (the date is left out).
    blank = copy.deepcopy(bom)
    blank["metadata"]["timestamp"] = ""
    digest = hashlib.sha256(json.dumps(blank, sort_keys=True).encode()).hexdigest()
    serial = "urn:uuid:" + str(uuid.uuid5(uuid.NAMESPACE_URL, "journeyman-ai-bom/" + digest))
    ordered = {"$schema": bom["$schema"], "bomFormat": bom["bomFormat"], "specVersion": bom["specVersion"], "serialNumber": serial}
    ordered.update({k: v for k, v in bom.items() if k not in ordered})
    return ordered


# ---------------------------------------------------------------------------------------------- SPDX 3.0.1

def spdx(timestamp: str) -> dict:
    catalog = read_catalog()
    emb = read_embedder()
    llama = read_llama_tag()
    version = read_app_version()
    candle_v, candle_lic = read_candle()

    def iri(name: str) -> str:
        return SPDX_BASE + name

    cinfo = "_:creationinfo"
    graph: list[dict] = []
    graph.append({"type": "CreationInfo", "@id": cinfo, "specVersion": "3.0.1", "created": timestamp,
                  "createdBy": [iri("Org-CrystalWardenLabs")], "createdUsing": [iri("Tool-ai_bom")],
                  "comment": "Our own assessment, not legal advice. Written from the app's model catalog by " + TOOL_NAME + "."})

    def element(type_: str, key: str, **props) -> dict:
        d = {"type": type_, "spdxId": iri(key), "creationInfo": cinfo}
        d.update(props)
        return d

    graph.append(element("Organization", "Org-CrystalWardenLabs", name=ORG))
    graph.append(element("Tool", "Tool-ai_bom", name=TOOL_NAME))

    orgs: dict[str, str] = {}

    def org(display: str) -> str:
        key = "Org-" + _slug(display)
        if key not in orgs:
            orgs[key] = display
            graph.append(element("Organization", key, name=display))
        return iri(key)

    licences: dict[str, str] = {}

    def licence(expr: str) -> str:
        key = "License-" + _slug(expr)
        if key not in licences:
            licences[key] = expr
            graph.append(element("simplelicensing_LicenseExpression", key, simplelicensing_licenseExpression=expr))
        return key

    rels: list[dict] = []

    def relate(kind: str, src: str, dst: list[str], comment: str | None = None):
        n = len(rels) + 1
        r = element("Relationship", f"Rel-{n:02d}", relationshipType=kind, **{"from": iri(src)}, to=[iri(d) for d in dst])
        if comment:
            r["comment"] = comment
        rels.append(r)

    graph.append(element(
        "software_Package", "Pkg-journeyman",
        name="Journeyman", software_packageVersion=version, software_primaryPurpose="application",
        summary="An offline desktop app for learning to program, with an optional local AI mentor.",
        suppliedBy=org(ORG), software_downloadLocation=REPO_URL,
    ))
    graph.append(element(
        "software_Package", "Pkg-llama.cpp",
        name="llama.cpp (llama-server)", software_packageVersion=llama, software_primaryPurpose="application",
        summary="Serves the mentor model on 127.0.0.1. Bundled in the app.",
        suppliedBy=org("ggml-org"), software_packageUrl=f"pkg:github/ggml-org/llama.cpp@{llama}",
        software_downloadLocation=f"https://github.com/ggml-org/llama.cpp/releases/tag/{llama}",
        comment="Verified at fetch time against the SHA-256 GitHub publishes for the release asset "
        "(app/scripts/fetch-sidecar.py). Not pinned in the repository.",
    ))
    graph.append(element(
        "software_Package", "Pkg-candle-transformers",
        name="candle-transformers", software_packageVersion=candle_v, software_primaryPurpose="library",
        summary="The Rust runtime the embedding model runs in, inside the app's own process.",
        software_packageUrl=f"pkg:cargo/candle-transformers@{candle_v}",
    ))
    relate("hasDeclaredLicense", "Pkg-journeyman", [licence("Apache-2.0")])
    relate("hasDeclaredLicense", "Pkg-llama.cpp", [licence(read_bundled_license("llama.cpp"))])
    if candle_lic != "NOASSERTION":
        relate("hasDeclaredLicense", "Pkg-candle-transformers", [licence(candle_lic)])

    def ai_package(key: str, **props):
        graph.append(element("ai_AIPackage", key, **props))

    for m in catalog:
        f = facts_for(m)
        repo, _rev, fname = split_hf_url(m["url"])
        key = "Ai-" + m["id"]
        ai_package(
            key,
            name=m["name"],
            software_packageVersion=f["version"],
            software_primaryPurpose="model",
            summary=f"{f['role']} {f['conversion']}",
            originatedBy=[org(m["maker"])],
            suppliedBy=org(f["converter"]),
            software_packageUrl=f"pkg:huggingface/{repo}?file_name={fname}",
            software_downloadLocation=m["url"],
            software_additionalPurpose=["model"],
            verifiedUsing=[{"type": "Hash", "algorithm": "sha256", "hashValue": m["sha256"]}],
            externalRef=[
                {"type": "ExternalRef", "externalRefType": "altWebPage", "locator": ["https://huggingface.co/" + f["upstream"]],
                 "comment": "The maker's model page."},
                {"type": "ExternalRef", "externalRefType": "documentation", "locator": [m["docs_url"]],
                 "comment": "The maker's documentation of the training data."},
            ],
            ai_typeOfModel=[f"Large language model, decoder-only transformer, about {m['params_b']:g} billion parameters, 4-bit quantized (GGUF)"],
            ai_domain=["education", "programming instruction"],
            ai_autonomyType="no",
            ai_limitation=" ".join(MENTOR_LIMITS + ["Out of scope: " + " ".join(MENTOR_OUT_OF_SCOPE)]),
            ai_informationAboutApplication=" ".join(MENTOR_INTENDED_USE) + " It is off by default, runs on the reader's computer only, "
            "is downloaded only when the reader asks, and is not offered on devices that cannot run it "
            "(the floor tier). The app discloses that it is an AI before the first question, labels every answer, "
            "and marks answers in machine-readable form.",
            ai_informationAboutTraining="Training data is the publisher's. " + m["training_data"] + " Journeyman did "
            "not train, fine-tune or change the model's weights.",
            ai_safetyRiskAssessment="medium",
            ai_useSensitivePersonalInformation="noAssertion",
            ai_standardCompliance=FRAMEWORKS,
            comment="ai_safetyRiskAssessment medium corresponds to the EU AI Act's limited-risk, transparency-only "
            "category. It is our own assessment, in ai-compliance/eu-ai-act.md, not a conformity assessment.",
        )
        relate("hasDeclaredLicense", key, [licence(m["license"])])
        relate("dependsOn", key, ["Pkg-llama.cpp"], "The model is served by llama.cpp.")
        relate("dependsOn", "Pkg-journeyman", [key], "Downloaded at the reader's request, not part of the app.")

    emb_key = "Ai-bge-small-en-v1.5"
    emb_url = "https://huggingface.co/" + emb["repo"]
    ai_package(
        emb_key,
        name=EMBEDDER_FACTS["name"],
        software_packageVersion=emb["revision"],
        software_primaryPurpose="model",
        summary="The embedding model that searches the pack's reading. Bundled in the app.",
        originatedBy=[org(EMBEDDER_FACTS["maker"])],
        suppliedBy=org(EMBEDDER_FACTS["maker"]),
        software_packageUrl=f"pkg:huggingface/{emb['repo']}@{emb['revision']}",
        software_downloadLocation=f"{emb_url}/tree/{emb['revision']}",
        verifiedUsing=[{"type": "Hash", "algorithm": "sha256", "hashValue": emb["files"]["model.safetensors"],
                        "comment": "model.safetensors. The tokenizer and config digests are pinned in app/scripts/fetch-embedder.py."}],
        externalRef=[{"type": "ExternalRef", "externalRefType": "altWebPage", "locator": [emb_url],
                      "comment": "The maker's model page."}],
        ai_typeOfModel=["Text embedding model, BERT encoder, 384-dimensional vectors, 32-bit floating point"],
        ai_domain=["education", "information retrieval"],
        ai_autonomyType="no",
        ai_limitation=" ".join(EMBEDDER_FACTS["limits"] + ["Out of scope: " + " ".join(EMBEDDER_FACTS["out_of_scope"])]),
        ai_informationAboutApplication=" ".join(EMBEDDER_FACTS["intended_use"]),
        ai_informationAboutTraining="Training data is the publisher's (BAAI). Journeyman did not train, fine-tune or change the model.",
        ai_safetyRiskAssessment="low",
        ai_useSensitivePersonalInformation="noAssertion",
        ai_standardCompliance=FRAMEWORKS,
        comment="ai_safetyRiskAssessment low is our own assessment: the model writes no text and decides nothing about a person.",
    )
    relate("hasDeclaredLicense", emb_key, [licence(read_bundled_license("bge-small"))])
    relate("dependsOn", emb_key, ["Pkg-candle-transformers"], "The model runs in candle, inside the app's own process.")
    relate("contains", "Pkg-journeyman", [emb_key, "Pkg-llama.cpp", "Pkg-candle-transformers"],
           "Bundled in the app.")

    root_ids = [iri("Pkg-journeyman")]
    element_ids = [e["spdxId"] for e in graph if "spdxId" in e and e["type"] != "SpdxDocument"] + [r["spdxId"] for r in rels]
    graph.extend(rels)
    document = element(
        "SpdxDocument", "Document", name="Journeyman AI bill of materials",
        profileConformance=["core", "software", "ai", "simpleLicensing"],
        rootElement=root_ids, element=[],
        comment="Our own assessment, not legal advice. Written by " + TOOL_NAME + " from the app's model catalog.",
    )
    document["element"] = [i for i in (element_ids + [r["spdxId"] for r in rels]) if i not in root_ids]
    # de-duplicate, keep order
    seen, uniq = set(), []
    for i in document["element"]:
        if i not in seen:
            seen.add(i)
            uniq.append(i)
    document["element"] = uniq
    graph.insert(1, document)
    return {"@context": "https://spdx.org/rdf/3.0.1/spdx-context.jsonld", "@graph": graph}


# ---------------------------------------------------------------------------------------------- writing and checking

def _dump(obj: dict) -> str:
    return json.dumps(obj, indent=2, ensure_ascii=False) + "\n"


def _stamp(path: pathlib.Path, kind: str) -> str | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    try:
        if kind == "cdx":
            return data["metadata"]["timestamp"]
        return next(e["created"] for e in data["@graph"] if e.get("type") == "CreationInfo")
    except (KeyError, StopIteration, TypeError):
        return None


def render(out_dir: pathlib.Path, date: str | None = None) -> dict[str, str]:
    """The text of each file. A committed file keeps its date while nothing else in it changes."""
    new = (date or datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")) + "T00:00:00Z"
    out = {}
    for name, kind, make in ((CDX_NAME, "cdx", cyclonedx), (SPDX_NAME, "spdx", spdx)):
        path = out_dir / name
        old = _stamp(path, kind)
        if old and date is None and path.read_text(encoding="utf-8") == _dump(make(old)):
            out[name] = path.read_text(encoding="utf-8")
        else:
            out[name] = _dump(make(new))
    return out


def check(out_dir: pathlib.Path) -> list[str]:
    """The names of the committed files that differ from what the app's catalog would produce."""
    bad = []
    for name, kind, make in ((CDX_NAME, "cdx", cyclonedx), (SPDX_NAME, "spdx", spdx)):
        path = out_dir / name
        old = _stamp(path, kind)
        if old is None or not path.exists() or path.read_text(encoding="utf-8") != _dump(make(old)):
            bad.append(name)
    return bad


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="exit 1 if the committed files differ from what would be written")
    ap.add_argument("--date", help="date a change, YYYY-MM-DD (default: today, UTC)")
    args = ap.parse_args(argv)
    out_dir = ROOT / OUT_DIR
    if args.check:
        bad = check(out_dir)
        if bad:
            print("These files differ from the app's model catalog: " + ", ".join(bad), file=sys.stderr)
            print("Run: python3 scripts/release/ai_bom.py", file=sys.stderr)
            return 1
        print("ai-compliance BOMs match the app's model catalog.")
        return 0
    out_dir.mkdir(exist_ok=True)
    for name, text in render(out_dir, args.date).items():
        path = out_dir / name
        if not path.exists() or path.read_text(encoding="utf-8") != text:
            path.write_text(text, encoding="utf-8")
            print("wrote", path.relative_to(ROOT))
    return 0


if __name__ == "__main__":
    sys.exit(main())
