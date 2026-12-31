"""Model-profile configuration pack for vllm_sm75 (``VLLM_SM75_CONFIG``).

One JSON env var carries the whole optimization configuration::

    {"version": 1, "profile": "auto",
     "profiles": {"<id>": {...}},
     "overrides": {"<field>": <value>}}

Profile selection: ``"auto"`` matches on ``model_type``/``architectures`` x
``tensor_parallel_size`` against ``profiles/<family>-tp<tp>.json``; ``"off"``
skips profiles (overrides + builtin defaults only); any other string is an
explicit profile id (builtin file, external ``VLLM_SM75_PROFILE_DIR`` file, or
inline ``profiles`` key).

Priority (high -> low); backfill only writes env keys absent from os.environ::

    1. explicit launch args      (vLLM owns them; never rewritten here)
    2. per-item legacy env       (already present in os.environ)
    3. env JSON "overrides"
    4. profile items/params      (+ profile-level overrides)
    5. builtin defaults          (equal to the pre-config-pack values)

Schema violations raise ``ValueError("SM75_CONFIG_INVALID <field>: <reason>")``.
``VLLM_SM75_OPT=0`` is handled in ``vllm_sm75.bind`` before this module loads.
"""
from __future__ import annotations

import json
import logging
import os
import re
from pathlib import Path

logger = logging.getLogger(__name__)

CONFIG_ENV = "VLLM_SM75_CONFIG"
PROFILE_DIR_ENV = "VLLM_SM75_PROFILE_DIR"
PROFILES_DIR = Path(__file__).resolve().parent / "profiles"
SCHEMA_VERSION = 1
AUTO = "auto"

# model_type aliases -> profile family prefix
FAMILY_ALIASES = {
    "qwen4_exp": "qwen4_exp",
    "qwen4_exp_text": "qwen4_exp",
    "qwen3_8_flash_next": "qwen4_exp",
}
# architectures fallback (only when model_type is missing)
ARCH_ALIASES = {
    "Qwen4ExpForConditionalGeneration": "qwen4_exp",
}

# bool switches; env = legacy per-item env name; default = pre-config-pack value
ITEM_SPECS = {
    "hcsp_shaped": {"env": "VLLM_SM75_HCSP_SHAPED", "default": False},
    "hc_fusion": {"env": "VLLM_SM75_HC_FUSION", "default": False},
    "hc_fusion_bm": {"env": "VLLM_SM75_HC_FUSION_BM", "default": False},
    "hc_tp": {"env": "VLLM_SM75_HC_TP", "default": False},
    "layernorm_fused": {"env": "VLLM_SM75_LAYERNORM_FUSED", "default": False},
    # Two legacy-default mismatches (034 vs mixed / cublas): do NOT backfill
    # the builtin default when neither profile nor overrides sets a value
    # (behaviour stays byte-identical for old rows).  The value below is the
    # single-source declaration for new configuration.
    "qsa_cublas_indexer": {
        "env": "VLLM_SM75_QSA_CUBLAS_INDEXER",
        "default": False,
        "explicit_only_default": True,
    },
    "qsa_flashinfer_prefill": {"env": "VLLM_SM75_QSA_FLASHINFER_PREFILL", "default": True},
    "qsa_selected_pages_prefill": {
        "env": "VLLM_SM75_QSA_SELECTED_PAGES_PREFILL",
        "default": False,
        "explicit_only_default": True,
    },
    "qsa_mixed_prefill": {"env": "VLLM_SM75_QSA_MIXED_PREFILL", "default": False},
    "qsa_prefill_logits_gemm": {"env": "VLLM_SM75_QSA_PREFILL_LOGITS_GEMM", "default": False},
    "qsa_prefill_gemm_fp16": {"env": "VLLM_SM75_QSA_PREFILL_GEMM_FP16", "default": False},
    "qwen38_hc_gemv": {"env": "VLLM_SM75_QWEN38_HC_GEMV", "default": False},
    "sm75_fp8_windows": {"env": "SM75_FP8_WINDOWS", "default": False},
    "sm75_fit_fp8_per_seq": {"env": "SM75_FIT_FP8_PER_SEQ", "default": False},
    "sm75_four_way_prefill": {"env": "SM75_FOUR_WAY_PREFILL", "default": False},
    # registry manifest auto_enabled: "auto" keeps the manifest default
    "gemv_m1": {"env": "VLLM_SM75_GEMV_M1", "default": "auto", "allow_auto": True},
    "gdn_tc": {"env": "VLLM_SM75_GDN_TC", "default": "auto", "allow_auto": True},
    "batch_sharded_sampling": {"env": "VLLM_SM75_BATCH_SHARDED_SAMPLING", "default": False},
}

# parameter / threshold fields; kind drives validation and env serialisation
PARAM_SPECS = {
    "hc_sp_min_tokens": {
        "env": "VLLM_SM75_HC_SP_MIN_TOKENS", "kind": "int", "min": 1, "default": 128,
    },
    "hc_fusion_max_m": {
        "env": "VLLM_SM75_HC_FUSION_MAX_M", "kind": "int", "min": 1, "default": 32,
    },
    "hc_fusion_max_n": {
        "env": "VLLM_SM75_HC_FUSION_MAX_N", "kind": "int", "min": 1, "default": 16384,
    },
    "hc_fusion_max_lowrank": {
        "env": "VLLM_SM75_HC_FUSION_MAX_LOWRANK", "kind": "int", "min": 1, "default": 512,
    },
    "hc_fusion_rows": {
        "env": "VLLM_SM75_HC_FUSION_ROWS", "kind": "int", "min": 1, "default": 4,
    },
    "hc_fusion_bm_size": {
        "env": "VLLM_SM75_HC_FUSION_BM_SIZE", "kind": "int",
        "min": 2, "max": 8, "clamp": True, "default": 4,
    },
    "hc_gemv_next_shapes": {
        "env": "VLLM_SM75_HC_GEMV_NEXT_SHAPES", "kind": "shapes4",
        "default": [[336, 10240, 1, 8], [320, 10240, 4, 4], [10240, 320, 1, 8]],
    },
    "gemv_m1_plans": {
        "env": "VLLM_SM75_GEMV_M1_PLANS", "kind": "plans",
        "default": {
            "2048x2560": [1, 1024, 4],
            "2560x768": [1, 2048, 4],
            "160x2560": [1, 4096, 4],
        },
    },
    "qsa_prefill_gemm_min_seq": {
        "env": "VLLM_SM75_QSA_PREFILL_GEMM_MIN_SEQ", "kind": "int", "default": 32768,
    },
    "qsa_prefill_gemm_col_slab": {
        "env": "VLLM_SM75_QSA_PREFILL_GEMM_COL_SLAB", "kind": "int", "default": 4096,
    },
    "qsa_prefill_gemm_rows": {
        "env": "VLLM_SM75_QSA_PREFILL_GEMM_ROWS", "kind": "int",
        "min": 64, "max": 2048, "clamp": True, "default": 256,
    },
    "qsa_mixed_min_tokens": {
        "env": "VLLM_SM75_QSA_MIXED_MIN_TOKENS", "kind": "int", "default": 128,
    },
    "qsa_short_prefill_max_seq": {
        "env": "VLLM_SM75_QSA_SHORT_PREFILL_MAX_SEQ", "kind": "int", "default": 16384,
    },
    "qsa_long_prefill_max_seq": {
        "env": "VLLM_SM75_QSA_LONG_PREFILL_MAX_SEQ", "kind": "int", "default": 262144,
    },
    "qsa_mixed_target_tp": {
        "env": "VLLM_SM75_QSA_MIXED_TARGET_TP", "kind": "int", "default": 8,
    },
    "qsa_cublas_raw_score_bytes": {
        "env": "VLLM_SM75_QSA_CUBLAS_RAW_SCORE_BYTES", "kind": "int", "default": 33554432,
    },
    "qsa_decode_tiles_per_prog": {
        "env": "VLLM_SM75_QSA_DECODE_TILES_PER_PROG", "kind": "int_or_null", "default": None,
    },
    "next_mixed_token_budget": {
        "env": "VLLM_SM75_NEXT_MIXED_TOKEN_BUDGET", "kind": "int", "min": 0, "default": 0,
    },
}

_PROFILE_KEYS = {
    "id", "schema", "match", "meta", "items", "params", "launch", "overrides",
}
_TOP_KEYS = {"version", "profile", "profiles", "overrides"}
_PLAN_KEY_RE = re.compile(r"^[0-9]+x[0-9]+$")

_CACHE = {"key": None, "result": None}


def reset_cache():
    """Test helper: forget the process-level idempotence cache."""
    _CACHE["key"] = None
    _CACHE["result"] = None


def _invalid(field, reason):
    raise ValueError("SM75_CONFIG_INVALID %s: %s" % (field, reason))


def _validate_item(field, spec, value):
    if isinstance(value, bool):
        return value
    if isinstance(value, int) and value in (0, 1):
        return bool(value)
    if spec.get("allow_auto") and isinstance(value, str) and value.strip().lower() == AUTO:
        return AUTO
    _invalid(field, "expected bool (true/false or 0/1), got %r" % (value,))


def _validate_param(field, spec, value):
    kind = spec["kind"]
    if kind == "int_or_null":
        if value is None:
            return None
        if isinstance(value, bool) or not isinstance(value, int):
            _invalid(field, "expected int or null, got %r" % (value,))
        return value
    if kind == "shapes4":
        if not isinstance(value, list) or not value:
            _invalid(field, "expected non-empty list [[n, k, rows, warps], ...]")
        out = []
        for idx, entry in enumerate(value):
            if not isinstance(entry, list) or len(entry) != 4:
                _invalid("%s[%d]" % (field, idx), "expected [n, k, rows, warps]")
            ints = []
            for v in entry:
                if isinstance(v, bool) or not isinstance(v, int):
                    _invalid("%s[%d]" % (field, idx), "expected 4 ints, got %r" % (entry,))
                ints.append(v)
            if ints[2] <= 0 or ints[3] <= 0:
                _invalid("%s[%d]" % (field, idx), "rows and warps must be positive")
            out.append(ints)
        return out
    if kind == "plans":
        if not isinstance(value, dict) or not value:
            _invalid(field, "expected object {\"NxK\": [bn, bk, warps], ...}")
        out = {}
        for key, entry in value.items():
            if not isinstance(key, str) or not _PLAN_KEY_RE.match(key):
                _invalid(field, "bad plan key %r; expected 'NxK' (e.g. '2048x2560')" % (key,))
            if not isinstance(entry, list) or len(entry) != 3:
                _invalid("%s.%s" % (field, key), "expected [bn, bk, warps]")
            ints = []
            for v in entry:
                if isinstance(v, bool) or not isinstance(v, int) or v <= 0:
                    _invalid("%s.%s" % (field, key), "expected 3 positive ints, got %r" % (entry,))
                ints.append(v)
            out[key] = ints
        return out
    # kind == "int" (default)
    if isinstance(value, bool) or not isinstance(value, int):
        _invalid(field, "expected int, got %r" % (value,))
    lo = spec.get("min")
    hi = spec.get("max")
    if (lo is not None and value < lo) or (hi is not None and value > hi):
        if spec.get("clamp"):
            clamped = value
            if lo is not None and clamped < lo:
                clamped = lo
            if hi is not None and clamped > hi:
                clamped = hi
            logger.warning("SM75_CONFIG_CLAMP %s=%d -> %d", field, value, clamped)
            return clamped
        if lo is not None and value < lo:
            _invalid(field, "value %d below minimum %d" % (value, lo))
        _invalid(field, "value %d above maximum %d" % (value, hi))
    return value


def _validate_section(mapping, specs, field, kind):
    if mapping is None:
        return {}
    if not isinstance(mapping, dict):
        _invalid(field, "expected object")
    out = {}
    for key, value in mapping.items():
        sub = "%s.%s" % (field, key)
        if key not in specs:
            _invalid(sub, "unknown %s; valid keys: %s"
                     % (kind, ", ".join(sorted(specs))))
        if specs is ITEM_SPECS:
            out[key] = _validate_item(sub, specs[key], value)
        else:
            out[key] = _validate_param(sub, specs[key], value)
    return out


def _validate_flat_overrides(mapping, field):
    if mapping is None:
        return {}
    if not isinstance(mapping, dict):
        _invalid(field, "expected object")
    out = {}
    for key, value in mapping.items():
        sub = "%s.%s" % (field, key)
        if key in ITEM_SPECS:
            out[key] = _validate_item(sub, ITEM_SPECS[key], value)
        elif key in PARAM_SPECS:
            out[key] = _validate_param(sub, PARAM_SPECS[key], value)
        else:
            valid = sorted(list(ITEM_SPECS) + list(PARAM_SPECS))
            _invalid(sub, "unknown field; valid fields: %s" % ", ".join(valid))
    return out


def _validate_profile_body(profile_id, body, field):
    if not isinstance(body, dict):
        _invalid(field, "expected profile object")
    unknown = sorted(set(body) - _PROFILE_KEYS)
    if unknown:
        _invalid(field, "unknown keys %s; valid keys: %s"
                 % (unknown, ", ".join(sorted(_PROFILE_KEYS))))
    if "id" in body and body["id"] != profile_id:
        _invalid(field + ".id", "must equal profile id %r" % (profile_id,))
    if "schema" in body:
        s = body["schema"]
        if isinstance(s, bool) or not isinstance(s, int) or s != SCHEMA_VERSION:
            _invalid(field + ".schema", "expected %d" % SCHEMA_VERSION)
    if "match" in body:
        match = body["match"]
        if not isinstance(match, dict):
            _invalid(field + ".match", "expected object")
        for k in ("model_type", "architectures"):
            if k in match:
                v = match[k]
                if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
                    _invalid(field + ".match." + k, "expected list of strings")
        if "tp" in match:
            v = match["tp"]
            if not isinstance(v, list) or not all(
                    isinstance(x, int) and not isinstance(x, bool) for x in v):
                _invalid(field + ".match.tp", "expected list of ints")
    if "meta" in body and not isinstance(body["meta"], dict):
        _invalid(field + ".meta", "expected object")
    if "launch" in body and not isinstance(body["launch"], dict):
        _invalid(field + ".launch", "expected object")
    return {
        "id": profile_id,
        "schema": SCHEMA_VERSION,
        "match": body.get("match") or {},
        "meta": body.get("meta") or {},
        "items": _validate_section(body.get("items"), ITEM_SPECS,
                                   field + ".items", "item"),
        "params": _validate_section(body.get("params"), PARAM_SPECS,
                                    field + ".params", "param"),
        "launch": body.get("launch") or {},
        "overrides": _validate_flat_overrides(body.get("overrides"),
                                              field + ".overrides"),
    }


def parse_config(raw):
    """Parse + validate the JSON text of VLLM_SM75_CONFIG."""
    if not isinstance(raw, str):
        _invalid("json", "expected a JSON string")
    try:
        data = json.loads(raw)
    except Exception as exc:  # noqa: BLE001 - json.JSONDecodeError + odd inputs
        raise ValueError("SM75_CONFIG_INVALID json: %s" % (exc,)) from None
    if not isinstance(data, dict):
        _invalid("json", "top level must be a JSON object")
    unknown = sorted(set(data) - _TOP_KEYS)
    if unknown:
        _invalid("json", "unknown top-level keys %s; valid keys: %s"
                 % (unknown, ", ".join(sorted(_TOP_KEYS))))
    version = data.get("version", SCHEMA_VERSION)
    if isinstance(version, bool) or not isinstance(version, int) or version != SCHEMA_VERSION:
        _invalid("version", "expected %d, got %r" % (SCHEMA_VERSION, version))
    profile = data.get("profile", AUTO)
    if not isinstance(profile, str) or not profile.strip():
        _invalid("profile", "expected non-empty string, got %r" % (profile,))
    inline = data.get("profiles", {})
    if not isinstance(inline, dict):
        _invalid("profiles", "expected object")
    profiles = {}
    for pid, body in inline.items():
        if not isinstance(pid, str) or not pid:
            _invalid("profiles", "profile id must be a non-empty string")
        profiles[pid] = _validate_profile_body(pid, body, "profiles." + pid)
    overrides = _validate_flat_overrides(data.get("overrides", {}), "overrides")
    return {
        "version": SCHEMA_VERSION,
        "profile": profile.strip(),
        "profiles": profiles,
        "overrides": overrides,
    }


def _read_profile_file(path, field):
    try:
        body = json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        raise ValueError("SM75_CONFIG_INVALID %s: %s" % (field, exc)) from None
    pid = Path(path).stem
    return _validate_profile_body(pid, body, field)


def _load_profiles(cfg):
    """Return {profile_id: (validated_body, source)}.

    Precedence: builtin files < external VLLM_SM75_PROFILE_DIR files <
    inline ``profiles`` in the JSON (the most explicit wins).
    """
    profiles = {}
    if PROFILES_DIR.is_dir():
        for p in sorted(PROFILES_DIR.glob("*.json")):
            profiles[p.stem] = (_read_profile_file(p, "profiles." + p.stem), "builtin")
    ext = os.environ.get(PROFILE_DIR_ENV, "").strip()
    if ext and Path(ext).is_dir():
        for p in sorted(Path(ext).glob("*.json")):
            profiles[p.stem] = (_read_profile_file(p, "profiles." + p.stem), "external")
    for pid, body in (cfg.get("profiles") or {}).items():
        profiles[pid] = (body, "inline")
    return profiles


def _extract_model_info(vllm_config):
    info = {"model_type": "", "architectures": [], "tp": None, "family": ""}
    if vllm_config is None:
        return info
    model_config = getattr(vllm_config, "model_config", None)
    parallel_config = getattr(vllm_config, "parallel_config", None)
    tp = getattr(parallel_config, "tensor_parallel_size", None)
    if isinstance(tp, int) and not isinstance(tp, bool):
        info["tp"] = tp
    if model_config is None:
        return info
    hf_text = getattr(model_config, "hf_text_config", None)
    mt = getattr(hf_text, "model_type", None) if hf_text is not None else None
    if not mt:
        hf_cfg = getattr(model_config, "hf_config", None)
        mt = getattr(hf_cfg, "model_type", None) if hf_cfg is not None else None
    archs = getattr(model_config, "architectures", None) or []
    try:
        archs = list(archs)
    except TypeError:
        archs = []
    info["model_type"] = mt if isinstance(mt, str) else ""
    info["architectures"] = [str(a) for a in archs]
    if info["model_type"]:
        info["family"] = FAMILY_ALIASES.get(info["model_type"], info["model_type"])
    elif info["architectures"]:
        info["family"] = ARCH_ALIASES.get(info["architectures"][0], "")
    return info


def _profile_match_ok(body, family, architectures, tp):
    match = body.get("match") or {}
    tps = match.get("tp")
    if tps and tp not in tps:
        return False
    mts = match.get("model_type")
    if mts:
        normalized = {FAMILY_ALIASES.get(x, x) for x in mts}
        if not family or family not in normalized:
            return False
    arches = match.get("architectures")
    if arches and architectures:
        if not set(arches) & set(architectures):
            return False
    return True


def _select_profile(cfg, profiles, info):
    choice = cfg["profile"]
    if choice == "off":
        return "off", None, "off"
    if choice == "auto":
        candidate = None
        if info["family"] and info["tp"] in (8, 4):
            candidate = "%s-tp%d" % (info["family"], info["tp"])
        if candidate and candidate in profiles:
            body, source = profiles[candidate]
            if _profile_match_ok(body, info["family"], info["architectures"], info["tp"]):
                return candidate, body, source
        logger.info(
            "SM75_CONFIG_PROFILE_MISS family=%s tp=%s -> default",
            info["model_type"] or info["family"] or "-",
            info["tp"] if info["tp"] is not None else "-",
        )
        print(
            "SM75_CONFIG_PROFILE_MISS family=%s tp=%s -> default"
            % (info["model_type"] or info["family"] or "-",
               info["tp"] if info["tp"] is not None else "-"),
            flush=True,
        )
        if "default" in profiles:
            body, source = profiles["default"]
            return "default", body, source
        return "default", {
            "id": "default", "schema": SCHEMA_VERSION, "match": {}, "meta": {},
            "items": {}, "params": {}, "launch": {}, "overrides": {},
        }, "builtin"
    if choice not in profiles:
        avail = ", ".join(sorted(profiles))
        _invalid("profile", "unknown profile id %r; available: %s" % (choice, avail))
    body, source = profiles[choice]
    return choice, body, source


def _format_item(value):
    if value is AUTO:
        return "auto"
    return "1" if value else "0"


def _format_param(value):
    if value is None:
        return None
    if isinstance(value, int):
        return str(value)
    return json.dumps(value, separators=(",", ":"), sort_keys=True)


def resolve(vllm_config=None, env=None):
    """Resolve fields without touching os.environ (pure helper for tests)."""
    env = os.environ if env is None else env
    raw = env.get(CONFIG_ENV, "")
    if not isinstance(raw, str) or not raw.strip():
        return None
    cfg = parse_config(raw)
    profiles = _load_profiles(cfg)
    info = _extract_model_info(vllm_config)
    profile_id, body, source = _select_profile(cfg, profiles, info)
    overrides = cfg["overrides"]
    pitems = body.get("items") or {} if body else {}
    pparams = body.get("params") or {} if body else {}
    pover = body.get("overrides") or {} if body else {}
    values = {}
    provenance = {}
    for name, spec in ITEM_SPECS.items():
        if name in overrides:
            value, prov = overrides[name], "overrides"
        elif name in pover:
            value, prov = pover[name], "profile"
        elif name in pitems:
            value, prov = pitems[name], "profile"
        else:
            value, prov = spec["default"], "default"
        values[name] = value
        provenance[name] = prov
    for name, spec in PARAM_SPECS.items():
        if name in overrides:
            value, prov = overrides[name], "overrides"
        elif name in pover:
            value, prov = pover[name], "profile"
        elif name in pparams:
            value, prov = pparams[name], "profile"
        else:
            value, prov = spec["default"], "default"
        values[name] = value
        provenance[name] = prov
    return {
        "config": cfg,
        "profile_id": profile_id,
        "source": source,
        "model": info,
        "values": values,
        "provenance": provenance,
        "overrides": overrides,
        "launch": (body.get("launch") if body else {}) or {},
    }


_LAUNCH_PATHS = {
    "tensor_parallel_size": ("parallel_config", "tensor_parallel_size"),
    "decode_context_parallel_size": ("parallel_config", "decode_context_parallel_size"),
    "enable_expert_parallel": ("parallel_config", "enable_expert_parallel"),
    "enable_hc_sp": ("parallel_config", "enable_hc_sp"),
    "max_num_batched_tokens": ("scheduler_config", "max_num_batched_tokens"),
    "long_prefill_token_threshold": ("scheduler_config", "long_prefill_token_threshold"),
    "long_prefill_token_threshold_adaptive": (
        "scheduler_config", "long_prefill_token_threshold_adaptive"),
    "max_num_seqs": ("scheduler_config", "max_num_seqs"),
    "max_model_len": ("model_config", "max_model_len"),
    "gpu_memory_utilization": ("cache_config", "gpu_memory_utilization"),
    "kv_cache_dtype": ("cache_config", "cache_dtype"),
    "block_size": ("cache_config", "block_size"),
    "cp_kv_cache_interleave_size": ("parallel_config", "cp_kv_cache_interleave_size"),
    "dcp_comm_backend": ("parallel_config", "dcp_comm_backend"),
}


def _log_launch_diff(vllm_config, launch):
    if not launch or vllm_config is None:
        return
    diffs = []
    for key, expected in launch.items():
        path = _LAUNCH_PATHS.get(key)
        if path is None:
            continue
        obj = vllm_config
        for part in path:
            obj = getattr(obj, part, None)
            if obj is None:
                break
        if obj is None:
            continue
        if isinstance(obj, str) or isinstance(expected, str):
            same = str(obj) == str(expected)
        else:
            same = obj == expected
        if not same:
            diffs.append("%s=%s(actual=%s)" % (key, expected, obj))
    if diffs:
        logger.info("SM75_CONFIG_LAUNCH_DIFF %s", " ".join(diffs))
        print("SM75_CONFIG_LAUNCH_DIFF %s" % " ".join(diffs), flush=True)


def bind(vllm_config=None):
    """Resolve VLLM_SM75_CONFIG for this process and backfill unset env keys."""
    raw = os.environ.get(CONFIG_ENV, "")
    if not isinstance(raw, str) or not raw.strip():
        return None
    info = _extract_model_info(vllm_config)
    key = (raw, info["family"], info["tp"], tuple(info["architectures"]))
    if _CACHE["key"] == key and _CACHE["result"] is not None:
        return _CACHE["result"]
    result = resolve(vllm_config)
    values = result["values"]
    provenance = result["provenance"]
    for name, spec in ITEM_SPECS.items():
        env_name = spec["env"]
        if env_name in os.environ:
            continue
        if provenance[name] == "default" and spec.get("explicit_only_default"):
            continue
        os.environ[env_name] = _format_item(values[name])
    for name, spec in PARAM_SPECS.items():
        env_name = spec["env"]
        if env_name in os.environ:
            continue
        encoded = _format_param(values[name])
        if encoded is None:
            continue
        os.environ[env_name] = encoded
    os.environ.setdefault("VLLM_SM75_PROFILE_ACTIVE", result["profile_id"])
    logger.info(
        "SM75_CONFIG_ACTIVE profile=%s family=%s tp=%s source=%s override_n=%d pid=%d",
        result["profile_id"],
        info["family"] or "-",
        info["tp"] if info["tp"] is not None else "-",
        result["source"],
        len(result["overrides"]),
        os.getpid(),
    )
    print(
        "SM75_CONFIG_ACTIVE profile=%s family=%s tp=%s source=%s override_n=%d pid=%d"
        % (result["profile_id"], info["family"] or "-",
           info["tp"] if info["tp"] is not None else "-",
           result["source"], len(result["overrides"]), os.getpid()),
        flush=True,
    )
    try:
        _log_launch_diff(vllm_config, result["launch"])
    except Exception:  # noqa: BLE001 - advisory diff must never block startup
        logger.debug("SM75_CONFIG_LAUNCH_DIFF skipped", exc_info=True)
    _CACHE["key"] = key
    _CACHE["result"] = result
    return result


def validate_env():
    """Early schema validation for install() (fail-fast on bad JSON)."""
    raw = os.environ.get(CONFIG_ENV, "")
    if not isinstance(raw, str) or not raw.strip():
        return None
    cfg = parse_config(raw)
    profiles = _load_profiles(cfg)
    choice = cfg["profile"]
    if choice not in (AUTO, "off") and choice not in profiles:
        avail = ", ".join(sorted(profiles))
        _invalid("profile", "unknown profile id %r; available: %s" % (choice, avail))
    return cfg
