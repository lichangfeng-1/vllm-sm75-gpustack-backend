#!/usr/bin/env python3
"""r30c09: C09 thin layer — route DCP q-gather/LSE/out collectives to FlashInfer
PCIe-IPC AllGather/ReduceScatter workspaces (env-gated, default off).

Edits on the sealed/r27win engine tree (post-seal, exactly-once, idempotent):
* NEW  vllm/distributed/device_communicators/flashinfer_pcie_ipc_dcp_ag_rs.py
       (copied from <dcp_fi_dir>/flashinfer_pcie_ipc_dcp_ag_rs.py)
* vllm/distributed/device_communicators/cuda_communicator.py
  - top: ``import os``
  - field: ``self.fi_pcie_ipc_dcp_ag_rs = None`` next to fi_pcie_ipc_ar_comm
  - construct: for the dcp group (unique_name prefix "dcp", world in (2,4)) when
    ``VLLM_SM75_DCP_FI_AGRS=1`` build ``FlashInferPcieIpcDcpAgRs``
  - all_gather: after the symm-mem fast path and before pynccl, try the DCP
    FI workspace; miss -> original path unchanged
  - reduce_scatter: at the top, try the DCP FI RS workspace; miss -> original
    path unchanged (this also covers VLLM_DISABLE_PYNCCL=1 hosts where the
    original path is the base-class torch.distributed collective)
  - destroy: destroy the DCP wrapper next to fi_pcie_ipc_ar_comm
* vllm/distributed/parallel_state.py
  - GroupCoordinator.graph_capture: capture() context for the DCP wrapper next
    to the AR one (new nullcontext slot + with-list entry)
  - module graph_capture(): also enter _DCP.graph_capture(context) when _DCP is
    present (the global helper only entered tp/pp/dp before)
* vllm/model_executor/warmup/kernel_warmup.py
  - top: ``import os``
  - after the AR warmup block: when ``VLLM_SM75_DCP_FI_AGRS=1`` call
    ``warmup_dcp_fi_agrs(worker)`` (builds the 3 workspaces, optional tune,
    one tiny warm launch per workspace, all before graph capture)

Usage: python3 apply_dcp_fi_agrs.py <site_packages_dir> [<dcp_fi_dir>]
Exit 0 on apply/verify OK; non-zero on any anchor miss or check failure.
"""
import py_compile
import shutil
import sys
from pathlib import Path

MODULE_NAME = "flashinfer_pcie_ipc_dcp_ag_rs.py"
MODULE_REL = "vllm/distributed/device_communicators/" + MODULE_NAME
CC_REL = "vllm/distributed/device_communicators/cuda_communicator.py"
PS_REL = "vllm/distributed/parallel_state.py"
KW_REL = "vllm/model_executor/warmup/kernel_warmup.py"

MARK = "SM75_DCP_FI_AGRS"

CC_EDITS = [
    (
        "cc_import_os",
        "import torch\nfrom torch.distributed import ProcessGroup\n",
        "import os\n\nimport torch\nfrom torch.distributed import ProcessGroup\n",
    ),
    (
        "cc_field",
        "        self.use_aiter_ag_rs: bool = False\n"
        "        self.use_aiter_tp_all_gather: bool = False\n",
        "        self.use_aiter_ag_rs: bool = False\n"
        "        self.use_aiter_tp_all_gather: bool = False\n"
        "        self.fi_pcie_ipc_dcp_ag_rs = None\n",
    ),
    (
        "cc_construct",
        "        if self.use_aiter_allreduce and self.world_size > 1:\n"
        "            self.aiter_ar_comm = AiterCustomAllreduce(\n"
        "                group=self.cpu_group,\n"
        "                device=self.device,\n"
        "                register_graph_buffers=register,\n"
        "            )\n",
        "        if (\n"
        '            unique_name.split(":")[0] == "dcp"\n'
        "            and self.world_size in (2, 4)\n"
        "            and self.device_group is not None\n"
        '            and os.getenv("VLLM_SM75_DCP_FI_AGRS", "0") == "1"\n'
        "        ):\n"
        "            from vllm.distributed.device_communicators."
        "flashinfer_pcie_ipc_dcp_ag_rs import (  # noqa: E501\n"
        "                FlashInferPcieIpcDcpAgRs,\n"
        "            )\n"
        "\n"
        "            self.fi_pcie_ipc_dcp_ag_rs = FlashInferPcieIpcDcpAgRs(\n"
        "                group=self.device_group,\n"
        "                tune_group=self.cpu_group,\n"
        "                device=self.device,\n"
        "            )\n"
        "\n"
        "        if self.use_aiter_allreduce and self.world_size > 1:\n"
        "            self.aiter_ar_comm = AiterCustomAllreduce(\n"
        "                group=self.cpu_group,\n"
        "                device=self.device,\n"
        "                register_graph_buffers=register,\n"
        "            )\n",
    ),
    (
        "cc_all_gather_hook",
        "        if dim == 0 and should_nccl_symm_mem_ag_rs():\n"
        "            return self._all_gather_symm_mem(input_.contiguous())\n"
        "\n"
        "        pynccl_comm = self.pynccl_comm\n",
        "        if dim == 0 and should_nccl_symm_mem_ag_rs():\n"
        "            return self._all_gather_symm_mem(input_.contiguous())\n"
        "\n"
        '        fi_dcp_agrs = getattr(self, "fi_pcie_ipc_dcp_ag_rs", None)\n'
        "        if fi_dcp_agrs is not None:\n"
        "            out = fi_dcp_agrs.try_all_gather(input_, dim)\n"
        "            if out is not None:\n"
        "                return out\n"
        "\n"
        "        pynccl_comm = self.pynccl_comm\n",
    ),
    (
        "cc_reduce_scatter_hook",
        "    def reduce_scatter(self, input_: torch.Tensor, dim: int = -1):\n"
        "        world_size = self.world_size\n"
        "        pynccl_comm = self.pynccl_comm\n"
        "        if pynccl_comm is None or pynccl_comm.disabled:\n",
        "    def reduce_scatter(self, input_: torch.Tensor, dim: int = -1):\n"
        "        world_size = self.world_size\n"
        '        fi_dcp_agrs = getattr(self, "fi_pcie_ipc_dcp_ag_rs", None)\n'
        "        if fi_dcp_agrs is not None:\n"
        "            out = fi_dcp_agrs.try_reduce_scatter(input_, dim)\n"
        "            if out is not None:\n"
        "                return out\n"
        "        pynccl_comm = self.pynccl_comm\n"
        "        if pynccl_comm is None or pynccl_comm.disabled:\n",
    ),
    (
        "cc_destroy",
        "        if self.fi_pcie_ipc_ar_comm is not None:\n"
        "            self.fi_pcie_ipc_ar_comm.destroy()\n"
        "            self.fi_pcie_ipc_ar_comm = None\n",
        "        if self.fi_pcie_ipc_ar_comm is not None:\n"
        "            self.fi_pcie_ipc_ar_comm.destroy()\n"
        "            self.fi_pcie_ipc_ar_comm = None\n"
        "        if self.fi_pcie_ipc_dcp_ag_rs is not None:\n"
        "            self.fi_pcie_ipc_dcp_ag_rs.destroy()\n"
        "            self.fi_pcie_ipc_dcp_ag_rs = None\n",
    ),
]

PS_EDITS = [
    (
        "ps_capture_decl",
        "        maybe_fi_pcie_ipc_context: AbstractContextManager[Any] = nullcontext()\n"
        "        maybe_aiter_ar_context = nullcontext()\n",
        "        maybe_fi_pcie_ipc_context: AbstractContextManager[Any] = nullcontext()\n"
        "        maybe_fi_dcp_agrs_context: AbstractContextManager[Any] = nullcontext()\n"
        "        maybe_aiter_ar_context = nullcontext()\n",
    ),
    (
        "ps_capture_group",
        "                fi_pcie_ipc_ar_comm = self.device_communicator.fi_pcie_ipc_ar_comm\n"
        "                if fi_pcie_ipc_ar_comm is not None:\n"
        "                    maybe_fi_pcie_ipc_context = fi_pcie_ipc_ar_comm.capture()\n",
        "                fi_pcie_ipc_ar_comm = self.device_communicator.fi_pcie_ipc_ar_comm\n"
        "                if fi_pcie_ipc_ar_comm is not None:\n"
        "                    maybe_fi_pcie_ipc_context = fi_pcie_ipc_ar_comm.capture()\n"
        "                fi_dcp_agrs = getattr(\n"
        '                    self.device_communicator, "fi_pcie_ipc_dcp_ag_rs", None\n'
        "                )\n"
        "                if fi_dcp_agrs is not None:\n"
        "                    maybe_fi_dcp_agrs_context = fi_dcp_agrs.capture()\n",
    ),
    (
        "ps_capture_with",
        "        with (\n"
        "            torch.cuda.stream(stream),\n"
        "            maybe_ca_context,\n"
        "            maybe_fi_pcie_ipc_context,\n"
        "            maybe_aiter_ar_context,\n"
        "        ):\n"
        "            yield graph_capture_context\n",
        "        with (\n"
        "            torch.cuda.stream(stream),\n"
        "            maybe_ca_context,\n"
        "            maybe_fi_pcie_ipc_context,\n"
        "            maybe_fi_dcp_agrs_context,\n"
        "            maybe_aiter_ar_context,\n"
        "        ):\n"
        "            yield graph_capture_context\n",
    ),
    (
        "ps_global_capture",
        "    with (\n"
        "        non_expandable_allocations() if non_expandable else nullcontext(),\n"
        "        tp.graph_capture(context),\n"
        "        pp.graph_capture(context),\n"
        "        dp.graph_capture(context),\n"
        "    ):\n"
        "        yield context\n",
        "    dcp_capture = (\n"
        "        _DCP.graph_capture(context)\n"
        "        if _DCP is not None\n"
        '        and getattr(_DCP.device_communicator, "fi_pcie_ipc_dcp_ag_rs", None)\n'
        "        is not None\n"
        "        else nullcontext()\n"
        "    )\n"
        "    with (\n"
        "        non_expandable_allocations() if non_expandable else nullcontext(),\n"
        "        tp.graph_capture(context),\n"
        "        pp.graph_capture(context),\n"
        "        dp.graph_capture(context),\n"
        "        dcp_capture,\n"
        "    ):\n"
        "        yield context\n",
    ),
]

KW_EDITS = [
    (
        "kw_import_os",
        "import gc\nimport json\nimport sys\n",
        "import gc\nimport json\nimport os\nimport sys\n",
    ),
    (
        "kw_hook",
        "    if envs.VLLM_ALLREDUCE_USE_FLASHINFER_PCIE_IPC:\n"
        "        from vllm.distributed.device_communicators import (\n"
        "            flashinfer_pcie_ipc_all_reduce,\n"
        "        )\n"
        "\n"
        "        flashinfer_pcie_ipc_all_reduce.warmup_flashinfer_pcie_ipc_allreduce(worker)\n",
        "    if envs.VLLM_ALLREDUCE_USE_FLASHINFER_PCIE_IPC:\n"
        "        from vllm.distributed.device_communicators import (\n"
        "            flashinfer_pcie_ipc_all_reduce,\n"
        "        )\n"
        "\n"
        "        flashinfer_pcie_ipc_all_reduce.warmup_flashinfer_pcie_ipc_allreduce(worker)\n"
        "\n"
        '    if os.getenv("VLLM_SM75_DCP_FI_AGRS", "0") == "1":\n'
        "        from vllm.distributed.device_communicators import (\n"
        "            flashinfer_pcie_ipc_dcp_ag_rs,\n"
        "        )\n"
        "\n"
        "        flashinfer_pcie_ipc_dcp_ag_rs.warmup_dcp_fi_agrs(worker)\n",
    ),
]


def _edit(text, name, old, new):
    old_hits = text.count(old)
    new_hits = text.count(new)
    # New text may contain the old text as a substring (e.g. an import added
    # above it); a single new hit then means the edit is already applied.
    if new_hits == 1 and new.count(old) >= 1 and old_hits == new.count(old) * new_hits:
        return text, False
    if old_hits == 1 and new_hits == 0:
        return text.replace(old, new, 1), True
    if old_hits == 0 and new_hits == 1:
        return text, False
    print("SM75_DCP_FI_AGRS_EDIT_MISS %s old=%d new=%d" % (name, old_hits, new_hits))
    return None, False


def _apply(path, edits, label):
    text = path.read_text(encoding="utf-8")
    changed = False
    for name, old, new in edits:
        text, edited = _edit(text, name, old, new)
        if text is None:
            return False
        changed = changed or edited
    if changed:
        path.write_text(text, encoding="utf-8", newline="\n")
    print("SM75_DCP_FI_AGRS_%s edited=%s" % (label, changed))
    return True


def main() -> int:
    if len(sys.argv) not in (2, 3):
        print("usage: apply_dcp_fi_agrs.py <site_packages_dir> [<dcp_fi_dir>]")
        return 2
    site = Path(sys.argv[1])
    mod_src = Path(sys.argv[2]) / MODULE_NAME if len(sys.argv) == 3 else None

    cc = site / CC_REL
    ps = site / PS_REL
    kw = site / KW_REL
    for p in (cc, ps, kw):
        if not p.is_file():
            print("SM75_DCP_FI_AGRS_MISS %s" % p)
            return 1

    # 1) install the new module (idempotent: byte-compare)
    dst = site / MODULE_REL
    if mod_src is not None:
        if not mod_src.is_file():
            print("SM75_DCP_FI_AGRS_MISS %s" % mod_src)
            return 1
        data = mod_src.read_bytes()
        if not dst.is_file() or dst.read_bytes() != data:
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(mod_src, dst)
            print("SM75_DCP_FI_AGRS_MODULE installed")
        else:
            print("SM75_DCP_FI_AGRS_MODULE already")
    if not dst.is_file():
        print("SM75_DCP_FI_AGRS_MISS module %s" % dst)
        return 1

    # 2) apply the three file edits
    for path, edits, label in (
        (cc, CC_EDITS, "CC"),
        (ps, PS_EDITS, "PS"),
        (kw, KW_EDITS, "KW"),
    ):
        if not _apply(path, edits, label):
            return 1

    # 3) read-back assertions
    cct = cc.read_text(encoding="utf-8")
    pst = ps.read_text(encoding="utf-8")
    kwt = kw.read_text(encoding="utf-8")
    modt = dst.read_text(encoding="utf-8")
    checks = [
        ("cc_os", cct.startswith("# SPDX-License-Identifier: Apache-2.0\n") and "import os\n\nimport torch\n" in cct),
        ("cc_field", cct.count("self.fi_pcie_ipc_dcp_ag_rs = None") == 2),
        ("cc_construct", cct.count("FlashInferPcieIpcDcpAgRs(") == 1),
        ("cc_ag_hook", cct.count("fi_dcp_agrs.try_all_gather(input_, dim)") == 1),
        ("cc_rs_hook", cct.count("fi_dcp_agrs.try_reduce_scatter(input_, dim)") == 1),
        ("cc_destroy", cct.count("fi_dcp_agrs") >= 1 and cct.count("self.fi_pcie_ipc_dcp_ag_rs.destroy()") == 1),
        ("ps_decl", pst.count("maybe_fi_dcp_agrs_context: AbstractContextManager[Any] = nullcontext()") == 1),
        ("ps_group", pst.count("maybe_fi_dcp_agrs_context = fi_dcp_agrs.capture()") == 1),
        ("ps_with", pst.count("            maybe_fi_dcp_agrs_context,\n") == 1),
        ("ps_global", pst.count("_DCP.graph_capture(context)") == 1 and pst.count("getattr(_DCP.device_communicator, \"fi_pcie_ipc_dcp_ag_rs\", None)") == 1),
        ("kw_os", kwt.count("import gc\nimport json\nimport os\nimport sys\n") == 1),
        ("kw_hook", kwt.count("warmup_dcp_fi_agrs(worker)") == 1 and kwt.count('os.getenv("VLLM_SM75_DCP_FI_AGRS", "0") == "1"') == 1),
        ("mod_mark", modt.count("SM75_DCP_FI_AGRS") >= 1 and "def try_all_gather" in modt and "def try_reduce_scatter" in modt),
    ]
    bad = [name for name, ok in checks if not ok]
    if bad:
        print("SM75_DCP_FI_AGRS_CHECK_BAD %s" % ",".join(bad))
        return 1

    # 4) syntax check all touched files
    for p in (dst, cc, ps, kw):
        py_compile.compile(str(p), doraise=True)

    print("SM75_DCP_FI_AGRS_APPLIED ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
