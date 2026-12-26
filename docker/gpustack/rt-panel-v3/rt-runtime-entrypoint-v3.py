#!/usr/bin/env python3
"""RT 面板镜像薄适配器 v3（窗口RT-P3，2026-12-25）。

与 v2 唯一差异（Q13 裁定，撤销 D3 错修）：不再默认置 SM75_PSTATE_DISABLE=1。
RT-P2 的 D3 把容器侧 pstate 链整体禁掉是治症状：真正缺的是
/usr/local/nvidia/lib64/libnvidia-api.so.1（panel-v3 层已烘入，宿主驱动同版）
与 supervisor 接线（rt-pstate-entrypoint.sh v3 已改起 pstate-supervisor.sh）。
撤销后 POWER_MODE=pstate 的行走完整链：supervisor 写 /tmp/pstate-state.json
（面板角标）、消费 /tmp/pstate-command.json（面板 P8 按钮）。
需要无 pstate 的纯净起服（如压测/排障）时，行 env 显式置 SM75_PSTATE_DISABLE=1
即回 v2 行为；旧 tag/旧键原样保留。

命名仍以 "runtime-entrypoint.py" 结尾＝刻意匹配 panel-sidecar.py 的
engine_args() 剥离规则；exec RT-1 交付的 rt-entrypoint.sh（参数翻译不变）。
"""
import os
import sys

RT_ENTRY = "/opt/sm75-rt-gpustack/rt-entrypoint.sh"

if __name__ == "__main__":
    os.execv(RT_ENTRY, [RT_ENTRY] + sys.argv[1:])
