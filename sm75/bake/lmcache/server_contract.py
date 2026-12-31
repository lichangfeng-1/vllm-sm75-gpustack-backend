"""LMCache 0.5.8 production B-profile command contract."""
from __future__ import annotations

import json
import re
from pathlib import Path

MANIFEST = Path(__file__).with_name("canonical-058.json")
CONNECTOR_MODULE = "lmcache.integration.vllm.lmcache_mp_connector"
SERVER_MODULE = "lmcache.v1.multiprocess.http_server"


def load_manifest() -> dict:
    return json.loads(MANIFEST.read_text(encoding="utf-8"))


def engine_connector() -> dict:
    return load_manifest()["runtime"]["engineConnector"]


def connector_json() -> str:
    return json.dumps(engine_connector(), ensure_ascii=False, separators=(",", ":"))


def validate_l2_dir(value: str) -> str:
    if not re.fullmatch(r"/data/cache/lmcache/disk/[0-9a-f]{64}", value):
        raise ValueError("L2 directory must be /data/cache/lmcache/disk/<64 lowercase hex>")
    return value


def server_argv(l2_dir: str, *, chunk_size: int = 400, metrics: bool = False) -> list[str]:
    validate_l2_dir(l2_dir)
    runtime = load_manifest()["runtime"]["server"]
    if chunk_size != runtime["chunkSize"]:
        raise ValueError(f"B profile requires chunk size {runtime['chunkSize']}")
    adapter = json.dumps({
        "type": "fs_native",
        "base_path": l2_dir,
        "max_capacity_gb": runtime["l2GiB"],
        "eviction": {
            "eviction_policy": runtime["evictionPolicy"],
            "trigger_watermark": runtime["triggerWatermark"],
            "eviction_ratio": runtime["evictionRatio"],
        },
    }, ensure_ascii=False, separators=(",", ":"))
    argv = [
        "-m", SERVER_MODULE,
        "--http-host", "127.0.0.1", "--http-port", str(runtime["httpPort"]),
        "--host", "127.0.0.1", "--port", str(runtime["rpcPort"]),
        "--transport", runtime["transport"],
        "--instance-id", runtime["instanceId"],
        "--chunk-size", str(chunk_size),
        "--supported-transfer-mode", "lmcache_driven",
        "--isolated-ipc", "--separate-object-groups",
        "--l1-size-gb", str(runtime["l1GiB"]),
        "--eviction-policy", runtime["evictionPolicy"],
        "--eviction-trigger-watermark", str(runtime["triggerWatermark"]),
        "--eviction-ratio", str(runtime["evictionRatio"]),
        "--l2-adapter", adapter,
    ]
    argv += ["--prometheus-port", "9090"] if metrics else ["--disable-observability"]
    return argv


def verify_server_argv(argv: list[str], l2_dir: str) -> None:
    expected = server_argv(l2_dir)
    if argv != expected:
        raise ValueError("LMCache server argv differs from canonical 0.5.8 B profile")
