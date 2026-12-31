#!/usr/bin/env python3
"""Engine-lite (option B) install: monitor + SM75Scheduler + engine spec hooks.

New files: instrumentator/monitor.py, instrumentator/dashboard.html,
v1/core/sched/scheduler_sm75.py.
String edits: v1/engine/core.py, v1/engine/async_llm.py,
instrumentator/metrics.py.

F6 fallback: if an *edit* anchor misses, the build continues with a
``ENGINE_LITE_PARTIAL:<markers>`` line (monitor+scheduler still installed);
a missing new-file source aborts.

Usage: python3 apply_engine_lite.py <site_packages_dir> <lite_src_dir>
"""
import shutil
import sys
from pathlib import Path

SITE = Path(sys.argv[1])
SRC = Path(sys.argv[2])
INSTR = SITE / "vllm/entrypoints/serve/instrumentator"
SCHED = SITE / "vllm/v1/core/sched"

NEW_FILES = [
    ("monitor.py", INSTR / "monitor.py"),
    ("dashboard.html", INSTR / "dashboard.html"),
    ("scheduler_sm75.py", SCHED / "scheduler_sm75.py"),
]

CORE_BLOCK = (
    "    # vllm-sm75 overlay: runtime speculative-decoding on/off. Reached from the\n"
    "    # frontend via the generic UTILITY channel (no dedicated core_client method).\n"
    "    # Toggling only changes whether drafting runs on subsequent steps; the draft\n"
    "    # model, CUDA graphs and draft KV cache stay resident.\n"
    "    def _spec_decode_toggle_supported(self) -> bool:\n"
    "        # 未传 --scheduler-cls(上游默认 scheduler)时这些方法不存在, 功能不可用;\n"
    "        # 此时降级为\"未配置\"(按钮置灰), 而不是让 /monitor 路由抛 AttributeError。\n"
    "        return hasattr(self.scheduler, \"is_spec_decode_configured\")\n"
    "\n"
    "    def set_speculative_decoding(self, enabled: bool) -> None:\n"
    "        if not self._spec_decode_toggle_supported():\n"
    "            return\n"
    "        self.scheduler.set_spec_decode_enabled(enabled)\n"
    "\n"
    "    def is_speculative_decoding_enabled(self) -> bool:\n"
    "        if not self._spec_decode_toggle_supported():\n"
    "            return False\n"
    "        return self.scheduler.is_spec_decode_enabled()\n"
    "\n"
    "    def is_speculative_decoding_configured(self) -> bool:\n"
    "        if not self._spec_decode_toggle_supported():\n"
    "            return False\n"
    "        return self.scheduler.is_spec_decode_configured()\n"
    "\n"
)

ASYNC_BLOCK = (
    "    # vllm-sm75 overlay: runtime speculative-decoding on/off. Uses the generic\n"
    "    # UTILITY channel (no dedicated core_client method needed); the engine-core\n"
    "    # methods are looked up by name on the other side.\n"
    "    async def set_speculative_decoding(self, enabled: bool) -> None:\n"
    "        await self.engine_core.call_utility_async(\n"
    "            \"set_speculative_decoding\", enabled\n"
    "        )\n"
    "\n"
    "    async def is_speculative_decoding_enabled(self) -> bool:\n"
    "        return await self.engine_core.call_utility_async(\n"
    "            \"is_speculative_decoding_enabled\"\n"
    "        )\n"
    "\n"
    "    async def is_speculative_decoding_configured(self) -> bool:\n"
    "        return await self.engine_core.call_utility_async(\n"
    "            \"is_speculative_decoding_configured\"\n"
    "        )\n"
    "\n"
)

METRICS_BLOCK = (
    "\n"
    "    # 单文件监控看板(自包含 HTML, 轮询同源 /metrics); 由 VLLM_MONITOR\n"
    "    # 控制开关, 关闭时不挂路由。\n"
    "    from .monitor import attach_router as attach_monitor_router\n"
    "\n"
    "    attach_monitor_router(app)\n"
)

EDITS = [
    (
        "core_utility",
        SITE / "vllm/v1/engine/core.py",
        "    def is_scheduler_paused(self) -> bool:\n"
        '        """Return whether the scheduler is in any pause state."""\n'
        "        return self.scheduler.pause_state != PauseState.UNPAUSED\n",
        "\n" + CORE_BLOCK,
    ),
    (
        "async_llm_utility",
        SITE / "vllm/v1/engine/async_llm.py",
        "    async def is_paused(self) -> bool:\n"
        '        """Return whether the engine is currently paused."""\n'
        "        return await self.engine_core.is_scheduler_paused_async()\n",
        "\n" + ASYNC_BLOCK,
    ),
    (
        "metrics_mount",
        INSTR / "metrics.py",
        "    metrics_route.path_regex = re.compile(\"^/metrics(?P<path>.*)$\")\n"
        "    app.routes.append(metrics_route)\n",
        METRICS_BLOCK,
    ),
]


def main() -> int:
    for name, dst in NEW_FILES:
        src = SRC / name
        if not src.is_file():
            print("ENGINE_LITE_MISS %s" % name)
            return 1
        shutil.copyfile(src, dst)
        print("ENGINE_LITE_NEW %s" % name)

    missing = []
    for marker, path, old, insert in EDITS:
        text = path.read_text(encoding="utf-8")
        hits = text.count(old)
        if hits != 1:
            missing.append(marker)
            print("ENGINE_LITE_EDIT_MISS marker=%s hits=%d" % (marker, hits))
            continue
        path.write_text(text.replace(old, old + insert), encoding="utf-8")
        print("ENGINE_LITE_EDIT_OK marker=%s" % marker)

    if missing:
        print("ENGINE_LITE_PARTIAL:%s" % ",".join(missing))
        return 0
    print("ENGINE_LITE_OK edits=%d" % len(EDITS))
    return 0


if __name__ == "__main__":
    sys.exit(main())
