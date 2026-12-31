# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: Copyright contributors to the vLLM project
"""FlashInfer PCIe CUDA-IPC all-gather / reduce-scatter for the DCP group (r30c09).

Thin, env-gated layer (default off) over flashinfer.comm's
``PcieIpcAllGatherWorkspace`` / ``PcieIpcReduceScatterWorkspace``.  It routes
the decode-context-parallel (DCP) group's collectives to FlashInfer PCIe IPC
workspaces when the per-rank shard payload stays inside the configured cap and
falls through to the original collectives otherwise:

  * q-gather  ``group.all_gather(query, dim=1)``            [T, H_local, D]
      r27win QSA dtype is ``float8_e4m3fn`` whenever the KV cache is
      fp8/fp8_e4m3 (qsa.py ``self.q_dtype``), else float16.  FlashInfer AG
      only accepts bf16/fp16/fp32, so an fp8 shard is transported with a
      byte-exact ``view(torch.float16)`` (last dim halved) and viewed back on
      return; AG moves opaque 16-byte packs, so the bit pattern is preserved.
  * LSE       ``cp_group.all_gather(cp_attn_lse, dim=0)``   fp32 [T, H_world]
  * out       ``cp_group.reduce_scatter(out, dim=1)``       fp32 [T, H_world, D]

Env gates (all default off):
  VLLM_SM75_DCP_FI_AGRS=1                  master switch
  VLLM_SM75_DCP_FI_AGRS_AG=0|1             permit AG paths (default 1 when master on)
  VLLM_SM75_DCP_FI_AGRS_RS=0|1             permit RS path  (default 1 when master on)
  VLLM_SM75_DCP_FI_AGRS_MAX_SHARD_BYTES    per-rank shard byte cap (default 65536)
  VLLM_SM75_DCP_FI_AGRS_TUNE=0|1           run workspace.tune() at warmup (default 0)
"""
from __future__ import annotations

import os
from contextlib import contextmanager
from typing import Any, Optional

import torch

from vllm.logger import init_logger

logger = init_logger(__name__)

_SUPPORTED_WORLD_SIZES = (2, 4)
_PACK_BYTES = 16
_DEFAULT_MAX_SHARD_BYTES = 65536
_FP8_E4M3 = getattr(torch, "float8_e4m3fn", None)


def is_enabled() -> bool:
    """Master env gate; default off keeps every call on the original path."""
    return os.getenv("VLLM_SM75_DCP_FI_AGRS", "0") == "1"


def _env_flag(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() not in ("0", "false", "no", "off", "")


def _env_int(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def pack_elements(element_size: int) -> int:
    return _PACK_BYTES // element_size


def round_up_numel(numel: int, element_size: int) -> int:
    p = pack_elements(element_size)
    n = int(numel)
    if n <= 0:
        return p
    return ((n + p - 1) // p) * p


def _prod(values) -> int:
    out = 1
    for v in values:
        out *= int(v)
    return out


def _norm_dim(ndim: int, dim: int) -> Optional[int]:
    d = int(dim)
    if d < 0:
        d += ndim
    if 0 <= d < ndim:
        return d
    return None


def plan_all_gather(shape, dim, world_size, element_size, max_shard_bytes):
    """Pure routing/layout plan for an all_gather routed to FI AG, or None.

    Returns ``(rows, hidden, target_shape)`` where the input is viewed as the
    2D ``[rows, hidden]`` tensor (rows = shape[0], trailing dims flattened);
    the workspace returns rank-major ``[world_size * rows, hidden]``; reshaping
    to ``(world_size,) + shape``, moving axis 0 to ``dim`` and reshaping to
    ``target_shape`` reproduces the collective semantics (Lei-010 recipe).
    """
    if world_size not in _SUPPORTED_WORLD_SIZES:
        return None
    if element_size not in (2, 4):
        return None
    ndim = len(shape)
    if ndim < 1:
        return None
    d = _norm_dim(ndim, dim)
    if d is None:
        return None
    numel = _prod(shape)
    if numel <= 0:
        return None
    if numel * element_size % _PACK_BYTES != 0:
        return None
    if numel * element_size > max_shard_bytes:
        return None
    rows = int(shape[0])
    if rows <= 0 or numel % rows != 0:
        return None
    hidden = numel // rows
    if hidden <= 0:
        return None
    target = tuple(shape[:d]) + (int(shape[d]) * world_size,) + tuple(shape[d + 1 :])
    return rows, hidden, target


def plan_reduce_scatter(shape, dim, world_size, element_size, max_shard_bytes):
    """Pure routing/layout plan for a reduce_scatter routed to FI RS, or None.

    Mirrors ``input_.movedim(0, dim).contiguous()`` (moved shape), chunks rows
    of ``shape[dim]`` by ``world_size`` rank-major, and returns
    ``(moved_shape, rows, hidden, out_shape)`` where ``out_shape`` is the
    workspace shard shape before ``movedim(0, dim).contiguous()``.
    """
    if world_size not in (2, 4):
        return None
    if element_size not in (2, 4):
        return None
    ndim = len(shape)
    if ndim < 1:
        return None
    d = _norm_dim(ndim, dim)
    if d is None:
        return None
    if int(shape[d]) <= 0 or int(shape[d]) % world_size != 0:
        return None
    numel = _prod(shape)
    if numel <= 0 or numel % world_size != 0:
        return None
    moved_shape = tuple(shape[1 : d + 1]) + (int(shape[0]),) + tuple(shape[d + 1 :])
    rows = int(moved_shape[0])
    if rows <= 0 or rows % world_size != 0 or numel % rows != 0:
        return None
    hidden = numel // rows
    if hidden <= 0:
        return None
    shard_numel = numel // world_size
    if shard_numel % pack_elements(element_size) != 0:
        return None
    if shard_numel * element_size > max_shard_bytes:
        return None
    out_shape = (rows // world_size,) + tuple(moved_shape[1:])
    return moved_shape, rows, hidden, out_shape


def _flashinfer_available() -> bool:
    try:
        import flashinfer.comm as fc

        return bool(
            hasattr(fc, "PcieIpcAllGatherWorkspace")
            and hasattr(fc, "PcieIpcReduceScatterWorkspace")
        )
    except Exception:  # noqa: BLE001 - optional dependency
        return False


class FlashInferPcieIpcDcpAgRs:
    """vLLM lifecycle wrapper for FlashInfer PCIe IPC AG/RS on the dcp group."""

    def __init__(
        self,
        group,
        tune_group=None,
        device=None,
    ) -> None:
        self.disabled = True
        self.initialized = False
        self.group = group
        self.tune_group = tune_group
        self.device = torch.device(device) if device is not None else torch.device(
            "cuda", torch.cuda.current_device()
        )
        self.world_size = _dist_world_size(group)
        self.rank = _dist_rank(group)
        self.max_shard_bytes = _env_int(
            "VLLM_SM75_DCP_FI_AGRS_MAX_SHARD_BYTES", _DEFAULT_MAX_SHARD_BYTES
        )
        self.allow_ag = _env_flag("VLLM_SM75_DCP_FI_AGRS_AG", True)
        self.allow_rs = _env_flag("VLLM_SM75_DCP_FI_AGRS_RS", True)
        self.tune_enabled = _env_flag("VLLM_SM75_DCP_FI_AGRS_TUNE", False)
        self.ag_fp16 = None
        self.ag_fp32 = None
        self.rs_fp32 = None
        self.stats = {
            "ag_hit": 0,
            "ag_fallback": 0,
            "rs_hit": 0,
            "rs_fallback": 0,
        }

        if not is_enabled():
            return
        if not _flashinfer_available():
            logger.warning_once(
                "SM75 DCP FI AG/RS requested but this FlashInfer build "
                "lacks PcieIpcAllGatherWorkspace/PcieIpcReduceScatterWorkspace."
            )
            return
        from vllm.platforms import current_platform

        if not current_platform.is_cuda():
            logger.warning_once("SM75 DCP FI AG/RS requires the CUDA platform.")
            return
        if self.world_size not in _SUPPORTED_WORLD_SIZES:
            logger.warning_once(
                "SM75 DCP FI AG/RS supports world_size %s; got %d.",
                _SUPPORTED_WORLD_SIZES,
                self.world_size,
            )
            return
        if tune_group is not None:
            try:
                from vllm.distributed.parallel_state import in_the_same_node_as

                if not all(in_the_same_node_as(tune_group, source_rank=0)):
                    logger.warning_once(
                        "SM75 DCP FI AG/RS requires all DCP ranks on one node."
                    )
                    return
            except Exception:  # noqa: BLE001 - best-effort locality check
                logger.warning_once(
                    "SM75 DCP FI AG/RS locality check failed; disabling."
                )
                return
        self.disabled = False

    def _workspaces(self):
        return [w for w in (self.ag_fp16, self.ag_fp32, self.rs_fp32) if w is not None]

    def setup(
        self,
        *,
        num_heads_local: int,
        head_dim: int,
        token_cap: int,
        token_buckets=(),
        tune_cache_prefix: Optional[str] = None,
    ) -> None:
        """Allocate (and optionally tune) the three workspaces at warmup.

        Workspace ``max_numel`` follows the decode-scale geometry (``T`` =
        per-step decode tokens, capped by ``token_cap``):
          ag_fp16 : [T, H_local * D]           -> T * H_local * D   (q-gather;
                    fp16 elements; an fp8 shard viewed as fp16 halves this)
          ag_fp32 : [T, world * H_local]       -> T * world * H_local (LSE)
          rs_fp32 : [world * H_local, T * D]   -> T * H_local * D   (out shard)
        """
        if self.disabled or self.initialized:
            return
        from flashinfer.comm import (
            PcieIpcAllGatherWorkspace,
            PcieIpcReduceScatterWorkspace,
        )

        w = self.world_size
        h_local = int(num_heads_local)
        d = int(head_dim)
        t_cap = int(token_cap)
        if h_local <= 0 or d <= 0 or t_cap <= 0:
            self.disabled = True
            return
        h_world = h_local * w
        ag16_max = round_up_numel(t_cap * h_local * d, 2)
        ag32_max = round_up_numel(t_cap * h_world, 4)
        rs32_max = round_up_numel(t_cap * h_local * d, 4)

        buckets = tuple(
            sorted({int(b) for b in token_buckets if int(b) > 0})
        ) or (1,)
        cache = tune_cache_prefix

        def _cache(suffix: str) -> Optional[str]:
            return f"{cache}_{suffix}.json" if cache else None

        self.ag_fp16 = PcieIpcAllGatherWorkspace(
            group=self.group,
            max_numel=ag16_max,
            dtype=torch.float16,
            tune_batches=buckets,
            tune_cache=_cache("ag16"),
        )
        self.ag_fp32 = PcieIpcAllGatherWorkspace(
            group=self.group,
            max_numel=ag32_max,
            dtype=torch.float32,
            tune_batches=buckets,
            tune_cache=_cache("ag32"),
        )
        self.rs_fp32 = PcieIpcReduceScatterWorkspace(
            group=self.group,
            max_numel=rs32_max,
            dtype=torch.float32,
            tune_batches=(h_local,),
            tune_cache=_cache("rs32"),
        )

        torch.accelerator.synchronize(self.device)
        for ws in self._workspaces():
            ws.rebind_stream()

        if self.tune_enabled:
            try:
                fp16_hiddens = [h_local * d]
                if h_local * d % 2 == 0:
                    fp16_hiddens.append(h_local * d // 2)  # fp8 shard as fp16 view
                self.ag_fp16.tune(fp16_hiddens)
                self.ag_fp32.tune([h_world])
                self.rs_fp32.tune([int(t) * d for t in buckets])
                torch.accelerator.synchronize(self.device)
                for ws in self._workspaces():
                    ws.rebind_stream()
            except Exception as err:  # noqa: BLE001 - degrade to seed policy
                logger.warning(
                    "SM75 DCP FI AG/RS tune failed (%s); continuing with seed "
                    "launch policy.",
                    err,
                )

        # One tiny collective per workspace to load the JIT'ed kernels now.
        self._warm_launch(h_local, d, h_world)
        torch.accelerator.synchronize(self.device)
        for ws in self._workspaces():
            ws.rebind_stream()
        self.initialized = True
        print(
            "SM75_DCP_FI_AGRS_ACTIVE world=%d heads_local=%d head_dim=%d "
            "token_cap=%d ag16_max_numel=%d ag32_max_numel=%d rs32_max_numel=%d "
            "max_shard_bytes=%d ag=%d rs=%d tune=%d"
            % (
                w,
                h_local,
                d,
                t_cap,
                ag16_max,
                ag32_max,
                rs32_max,
                self.max_shard_bytes,
                int(self.allow_ag),
                int(self.allow_rs),
                int(self.tune_enabled),
            ),
            flush=True,
        )

    def _warm_launch(self, h_local: int, d: int, h_world: int) -> None:
        dev = self.device
        try:
            if self.ag_fp16 is not None:
                self.ag_fp16.all_gather(
                    torch.zeros((1, h_local * d), dtype=torch.float16, device=dev)
                )
            if self.ag_fp32 is not None:
                self.ag_fp32.all_gather(
                    torch.zeros((1, h_world), dtype=torch.float32, device=dev)
                )
            if self.rs_fp32 is not None:
                self.rs_fp32.reduce_scatter(
                    torch.zeros(
                        (self.world_size * h_local, d),
                        dtype=torch.float32,
                        device=dev,
                    )
                )
        except Exception as err:  # noqa: BLE001 - fail closed on warmup error
            logger.warning(
                "SM75 DCP FI AG/RS warm launch failed (%s); disabling.", err
            )
            self.disabled = True

    def _note(self, key: str) -> None:
        self.stats[key] = self.stats.get(key, 0) + 1
        total = sum(self.stats.values())
        if total % 512 == 0 and self.rank == 0:
            print(
                "SM75_DCP_FI_AGRS_STATS rank=%d %s"
                % (self.rank, dict(self.stats)),
                flush=True,
            )

    def try_all_gather(self, input_: torch.Tensor, dim: int) -> Optional[torch.Tensor]:
        if (
            self.disabled
            or not self.initialized
            or not self.allow_ag
            or not input_.is_cuda
        ):
            return None
        dtype = input_.dtype
        is_fp8 = _FP8_E4M3 is not None and dtype is _FP8_E4M3
        if dtype is torch.float16 or is_fp8:
            ws = self.ag_fp16
        elif dtype is torch.float32:
            ws = self.ag_fp32
        else:
            return None
        if ws is None:
            return None
        shape = tuple(input_.shape)
        ndim = input_.dim()
        d = _norm_dim(ndim, dim) if ndim >= 1 else None
        if d is None:
            self._note("ag_fallback")
            return None
        inp = input_ if input_.is_contiguous() else input_.contiguous()
        if is_fp8:
            # Bit-exact transport: fp8 bytes reinterpreted as fp16 pairs.
            if inp.stride(-1) != 1 or shape[-1] % 2 != 0:
                self._note("ag_fallback")
                return None
            inp = inp.view(torch.float16)
        vshape = tuple(inp.shape)
        plan = plan_all_gather(
            vshape, d, self.world_size, inp.element_size(), self.max_shard_bytes
        )
        if plan is None:
            self._note("ag_fallback")
            return None
        rows, hidden, target = plan
        if inp.numel() > ws.max_numel:
            self._note("ag_fallback")
            return None
        view = inp.view(rows, hidden)
        if view.data_ptr() % _PACK_BYTES != 0:
            self._note("ag_fallback")
            return None
        try:
            if not ws.supports(view):
                self._note("ag_fallback")
                return None
        except Exception:  # noqa: BLE001 - unsupported shape -> NCCL
            self._note("ag_fallback")
            return None
        out2d = ws.all_gather(view)
        out = out2d.view((self.world_size,) + vshape)
        out = out.movedim(0, d)
        out = out.reshape(target)
        if is_fp8:
            out = out.contiguous().view(dtype)
        self._note("ag_hit")
        return out

    def try_reduce_scatter(
        self, input_: torch.Tensor, dim: int
    ) -> Optional[torch.Tensor]:
        if (
            self.disabled
            or not self.initialized
            or not self.allow_rs
            or not input_.is_cuda
            or input_.dtype is not torch.float32
        ):
            return None
        ws = self.rs_fp32
        if ws is None:
            return None
        shape = tuple(input_.shape)
        ndim = input_.dim()
        d = _norm_dim(ndim, dim) if ndim >= 1 else None
        if d is None:
            self._note("rs_fallback")
            return None
        plan = plan_reduce_scatter(
            shape, d, self.world_size, input_.element_size(), self.max_shard_bytes
        )
        if plan is None:
            self._note("rs_fallback")
            return None
        _moved_shape, rows, hidden, out_shape = plan
        moved = input_.movedim(0, d).contiguous()
        if moved.numel() // self.world_size > ws.max_numel:
            self._note("rs_fallback")
            return None
        view = moved.view(rows, hidden)
        if view.data_ptr() % _PACK_BYTES != 0:
            self._note("rs_fallback")
            return None
        try:
            if not ws.supports(view):
                self._note("rs_fallback")
                return None
        except Exception:  # noqa: BLE001 - unsupported shape -> NCCL
            self._note("rs_fallback")
            return None
        out2d = ws.reduce_scatter(view)
        out = out2d.view(out_shape)
        out = out.movedim(0, d).contiguous()
        self._note("rs_hit")
        return out

    @contextmanager
    def capture(self):
        """Move the single-stream workspaces to/from the capture stream."""
        if self.disabled or not self.initialized:
            yield
            return
        torch.accelerator.synchronize(self.device)
        for ws in self._workspaces():
            ws.rebind_stream()
        try:
            yield
        finally:
            torch.accelerator.synchronize(self.device)
            for ws in self._workspaces():
                ws.rebind_stream()

    def destroy(self) -> None:
        if self.disabled and not self._workspaces():
            return
        for ws in self._workspaces():
            ws.destroy()
        self.ag_fp16 = None
        self.ag_fp32 = None
        self.rs_fp32 = None
        self.initialized = False
        if self.rank == 0 and any(self.stats.values()):
            print(
                "SM75_DCP_FI_AGRS_STATS rank=%d %s" % (self.rank, dict(self.stats)),
                flush=True,
            )


def _dist_world_size(group) -> int:
    import torch.distributed as dist

    try:
        return int(dist.get_world_size(group)) if group is not None else 1
    except Exception:  # noqa: BLE001
        return 1


def _dist_rank(group) -> int:
    import torch.distributed as dist

    try:
        return int(dist.get_rank(group)) if group is not None else 0
    except Exception:  # noqa: BLE001
        return 0


def warmup_dcp_fi_agrs(worker) -> None:
    """Construct/tune the DCP AG/RS workspaces before CUDA graph capture."""
    if not is_enabled():
        return
    from vllm.distributed.device_communicators.cuda_communicator import (
        CudaCommunicator,
    )
    from vllm.distributed.parallel_state import get_dcp_group

    try:
        dcp_group = get_dcp_group()
    except AssertionError:
        return
    comm = getattr(dcp_group, "device_communicator", None)
    if not isinstance(comm, CudaCommunicator):
        return
    pcie = getattr(comm, "fi_pcie_ipc_dcp_ag_rs", None)
    if pcie is None or pcie.disabled:
        return
    if worker.vllm_config.parallel_config.use_ubatching:
        logger.warning_once(
            "SM75 DCP FI AG/RS does not support DBO/multi-ubatch; "
            "falling back to NCCL."
        )
        pcie.disabled = True
        return

    vllm_config = worker.vllm_config
    model_config = worker.model_config
    parallel_config = vllm_config.parallel_config
    num_heads_local = model_config.get_num_attention_heads(parallel_config)
    head_dim = model_config.get_head_size()
    capture_sizes = vllm_config.compilation_config.cudagraph_capture_sizes or []
    max_num_seqs = vllm_config.scheduler_config.max_num_seqs
    token_cap = max(
        [int(max_num_seqs)] + [int(s) for s in capture_sizes if int(s) > 0]
    )
    ranks = "-".join(str(r) for r in dcp_group.ranks)
    tune_prefix = None
    try:
        from vllm.model_executor.warmup.flashinfer_autotune_cache import (
            resolve_flashinfer_autotune_file,
        )

        base = resolve_flashinfer_autotune_file(worker.model_runner)
        tune_prefix = str(base.with_name(f"pcie_ipc_agrs_dcp_{ranks}"))
    except Exception:  # noqa: BLE001 - cache location is best-effort
        tune_prefix = None

    pcie.setup(
        num_heads_local=int(num_heads_local),
        head_dim=int(head_dim),
        token_cap=int(token_cap),
        token_buckets=capture_sizes,
        tune_cache_prefix=tune_prefix,
    )
