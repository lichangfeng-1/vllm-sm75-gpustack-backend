"""SM75 (Turing) optional optimizations — gated, individually switchable.

Gate order (short-circuits in this order):

1. compute capability must be 7.5 (checked lazily; CUDA may not be initialised at import time)
2. ``VLLM_SM75_OPT`` = ``auto`` | ``0`` | ``1``
3. per-item flag, e.g. ``VLLM_SM75_HC_FUSE`` = ``auto`` | ``0`` | ``1``
4. explicit launch arguments win over all of the above

With ``VLLM_SM75_OPT=0`` nothing in this package is imported beyond this module, and the
engine must behave byte-identically to the baseline image.
"""

import logging
import os

__all__ = ["install", "enabled", "opt_mode", "bind"]

logger = logging.getLogger(__name__)

_INSTALLED = False
_CC_OK = None

# Managed per-item switch env names (mirror of config.ITEM_SPECS[*]["env"]).
# Kept here so that VLLM_SM75_OPT=0 can force them off without importing
# vllm_sm75.config (the "OPT=0 loads no submodule" contract).
_MANAGED_SWITCH_ENVS = (
    "VLLM_SM75_HCSP_SHAPED",
    "VLLM_SM75_HC_FUSION",
    "VLLM_SM75_HC_FUSION_BM",
    "VLLM_SM75_HC_TP",
    "VLLM_SM75_LAYERNORM_FUSED",
    "VLLM_SM75_QSA_CUBLAS_INDEXER",
    "VLLM_SM75_QSA_FLASHINFER_PREFILL",
    "VLLM_SM75_QSA_SELECTED_PAGES_PREFILL",
    "VLLM_SM75_QSA_MIXED_PREFILL",
    "VLLM_SM75_QSA_PREFILL_LOGITS_GEMM",
    "VLLM_SM75_QSA_PREFILL_GEMM_FP16",
    "VLLM_SM75_QWEN38_HC_GEMV",
    "SM75_FP8_WINDOWS",
    "SM75_FIT_FP8_PER_SEQ",
    "SM75_FOUR_WAY_PREFILL",
    "VLLM_SM75_GEMV_M1",
    "VLLM_SM75_GDN_TC",
    "VLLM_SM75_BATCH_SHARDED_SAMPLING",
)


def _capability_ok():
    global _CC_OK
    if _CC_OK is None:
        try:
            import torch

            _CC_OK = bool(torch.cuda.is_available()) and torch.cuda.get_device_capability() == (7, 5)
        except Exception:  # noqa: BLE001 - import-time environments can be odd
            # Do not cache a transient failure: a CPU-only utility process must not
            # permanently disable the gate for the engine process that follows.
            return False
    return _CC_OK


def opt_mode():
    v = os.environ.get("VLLM_SM75_OPT", "auto").strip().lower()
    if v in ("auto", "0", "1"):
        return v
    # Fail closed: a typo such as VLLM_SM75_OPT=off must not enable the auto items.
    logger.warning("vllm_sm75: invalid VLLM_SM75_OPT=%r, treating it as '0'", v)
    return "0"


def enabled(item):
    """Whether ``item`` should be active right now."""
    if opt_mode() == "0":
        return False
    if not _capability_ok():
        return False
    flag = os.environ.get("VLLM_SM75_" + item.upper(), "auto").strip().lower()
    if flag == "0":
        return False
    if flag == "1":
        return True
    from .registry import AUTO_ENABLED

    return item in AUTO_ENABLED


def bind(vllm_config=None):
    """Apply VLLM_SM75_CONFIG (model-profile config pack) to this process.

    With VLLM_SM75_OPT=0 the master gate wins: every managed switch env is
    forced to "0" and the JSON is neither parsed nor backfilled (no submodule
    is imported).  Otherwise, when VLLM_SM75_CONFIG is unset this is a no-op.
    """
    if opt_mode() == "0":
        for name in _MANAGED_SWITCH_ENVS:
            os.environ[name] = "0"
        return None
    if not os.environ.get("VLLM_SM75_CONFIG", "").strip():
        return None
    from . import config as _config

    return _config.bind(vllm_config)


def install():
    """Register every enabled item. Idempotent; must stay cheap when everything is off."""
    global _INSTALLED
    if _INSTALLED:
        return
    _INSTALLED = True
    if opt_mode() == "0" or not _capability_ok():
        return
    if os.environ.get("VLLM_SM75_CONFIG", "").strip():
        from . import config as _config

        _config.validate_env()
    from . import registry

    failed = registry.install_all(enabled)
    # hc_tp 是 fail-closed 项：半安装态＝分片权重＋原 forward＝静默算错，比停服更糟。
    # registry.install_all 的 except Exception 会吞掉 item 抛的 RuntimeError，故须在此显式重抛。
    #
    # ★C2 修法：本门**只覆盖 install 期失败**。切分期（post-load 钩子）的失败不走这里——
    # install() 在插件加载期一次性求值（_INSTALLED 幂等），那时切分尚未发生，
    # _IRRECOVERABLE 恒 False ⇒ v2 在此读它属「生产不可达态」＝装饰分支，已取消。
    # 切分期的 fail-closed 由**异常传播**保证（须有测试钉住，见 Step1）：
    #   _run_sharding 抛错 → 模型级钩子无 try → model_loader/utils.py:158 无守卫
    #   → base_loader.py:91 → load_model 抛 → worker 起服失败。
    # _IRRECOVERABLE 仍保留为**状态标记**（供 uninstall 拒绝与诊断），不再声称被本门消费。
    if enabled("hc_tp") and "hc_tp" in failed:
        raise RuntimeError(
            "vllm_sm75: hc_tp install failed; refusing to start half-installed "
            "(sharded weights + original forward = silent wrong results)"
        )
