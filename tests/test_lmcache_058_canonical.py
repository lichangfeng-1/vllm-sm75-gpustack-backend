from pathlib import Path
import importlib.util
import json
import sys

import pytest

ROOT = Path(__file__).resolve().parents[1]
LMCACHE = ROOT / "ultra/source/lmcache"


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, LMCACHE / filename)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


installer = load("sm75_lmcache_058_installer", "install_lmcache_v034.py")
contract = load("sm75_lmcache_058_contract", "server_contract.py")
L2 = "/data/cache/lmcache/disk/" + "a" * 64


def test_pinned_artifacts_and_wheel_members_are_exact():
    manifest = installer.verify_artifacts()
    assert manifest["version"] == "0.5.8"
    assert manifest["build"]["wheel"]["sha256"] == "47dea5f7409a491ec1199436004afd2245e927500f7d0275013b0b1c16cc22bb"
    assert len(manifest["build"]["nativeLibraries"]) == 4


def test_tampered_artifact_is_rejected(monkeypatch):
    original = installer.sha256
    monkeypatch.setattr(installer, "sha256", lambda path: "0" * 64 if path.suffix == ".whl" else original(path))
    with pytest.raises(RuntimeError, match="artifact SHA256 mismatch"):
        installer.verify_artifacts()


def test_wrong_connector_module_hash_is_rejected(monkeypatch):
    manifest = installer.load_manifest()
    manifest["build"]["wheelMembers"]["lmcache/integration/vllm/lmcache_mp_connector.py"] = "0" * 64
    monkeypatch.setattr(installer, "load_manifest", lambda: manifest)
    with pytest.raises(RuntimeError, match="wheel module SHA256 mismatch"):
        installer.verify_artifacts()


def test_manifest_version_is_top_level_and_check_stack_consumes_it(monkeypatch):
    manifest = installer.load_manifest()
    assert manifest["version"] == "0.5.8"
    assert "version" not in manifest["build"]
    seen = []
    original = installer.load_manifest

    def tracked_manifest():
        data = original()
        seen.append(data["version"])
        return data

    monkeypatch.setattr(installer, "load_manifest", tracked_manifest)
    installer.check_stack({"torch": "2.14.0+cu130", "vllm": "0.34.0", "lmcache": "0.5.8"})
    assert seen == ["0.5.8"]


def test_stack_requires_exact_versions_and_preserves_protected_packages():
    installed = {"torch": "2.14.0+cu130", "vllm": "0.34.0", "lmcache": "0.5.8",
                 "flashinfer-python": "0.7.3"}
    installer.check_stack(installed)
    assert installer.protected(installed) == {"torch": "2.14.0+cu130", "vllm": "0.34.0",
                                               "flashinfer-python": "0.7.3"}
    with pytest.raises(RuntimeError, match="lmcache must be 0.5.8"):
        installer.check_stack(installed | {"lmcache": "0.5.5"})


def test_server_argv_matches_production_b_profile_and_l2_eviction():
    argv = contract.server_argv(L2)
    assert argv[:2] == ["-m", "lmcache.v1.multiprocess.http_server"]
    assert argv[-1] == "--disable-observability"
    assert "--prometheus-port" not in argv
    adapter = json.loads(argv[argv.index("--l2-adapter") + 1])
    assert adapter["type"] == "fs_native"
    assert adapter["max_capacity_gb"] == 120
    assert adapter["eviction"] == {"eviction_policy": "LRU", "trigger_watermark": 0.8,
                                    "eviction_ratio": 0.2}
    contract.verify_server_argv(argv, L2)


def test_server_argv_rejects_wrong_chunk_path_and_drift():
    with pytest.raises(ValueError, match="chunk size"):
        contract.server_argv(L2, chunk_size=784)
    with pytest.raises(ValueError, match="L2 directory"):
        contract.server_argv("/tmp/cache")
    argv = contract.server_argv(L2)
    argv[argv.index("--l1-size-gb") + 1] = "8"
    with pytest.raises(ValueError, match="differs from canonical"):
        contract.verify_server_argv(argv, L2)


def test_engine_connector_points_to_exact_058_module():
    connector = contract.engine_connector()
    assert connector["kv_connector"] == "LMCacheMPConnector"
    assert connector["kv_connector_module_path"] == "lmcache.integration.vllm.lmcache_mp_connector"
    assert connector["kv_connector_extra_config"]["lmcache.mp.port"] == 8100
    assert connector["kv_connector_extra_config"]["lmcache.mp.isolated_ipc"] is True
