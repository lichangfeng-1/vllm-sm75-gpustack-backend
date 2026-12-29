#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""主机指标单测（r6）：帧顶层 host 主机指标采集——

/proc/stat 双采样差值（跨 tick 快照）、cpuinfo 型号/均值频率（sysfs khz 优先）、loadavg、
meminfo（used=total−available、swap used=total−free）、uptime、温度（thermal 优先 hwmon 兜底、
异常值剔除）、缺失/无权限逐项 null 不抛、HOST_KEYS 形状与帧接线（老消费端兼容：仅新增可选键）。

运行：python3 -I tests/test_probe_host_metrics.py。零依赖 stdlib；mock /proc 与 /sys 目录树。
"""
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PROBE_DIR = os.path.dirname(HERE)
sys.path.insert(0, PROBE_DIR)

import probe_core  # noqa: E402

STAT_1 = "cpu  100 20 30 400 10 5 2 0 0 0\ncpu0 50 10 15 200 5 2 1 0 0 0\nintr 123\n"
STAT_2 = "cpu  200 40 60 800 20 10 4 0 0 0\n"  # busy 334? 计算见断言
CPUINFO = ("processor\t: 0\nmodel name\t: Intel(R) Xeon(R) Silver 4114 CPU @ 2.20GHz\n"
           "cpu MHz\t\t: 2199.555\nprocessor\t: 1\nmodel name\t: Intel(R) Xeon(R) Silver 4114 CPU @ 2.20GHz\n"
           "cpu MHz\t\t: 2200.445\n")
LOADAVG = "0.52 0.40 0.36 2/1842 99731\n"
MEMINFO = ("MemTotal:       65536000 kB\nMemFree:         8000000 kB\n"
           "MemAvailable:   24000000 kB\nBuffers:          512000 kB\n"
           "SwapTotal:       2097148 kB\nSwapFree:        1048576 kB\n")
UPTIME = "123456.78 987654.32\n"


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


class TestStatParsing(unittest.TestCase):
    def test_basic(self):
        # total=100+20+30+400+10+5+2=567, idle=400+10=410, busy=157
        self.assertEqual(probe_core.parse_proc_stat_cpu(STAT_1), (157, 567))

    def test_no_iowait_column(self):
        self.assertEqual(probe_core.parse_proc_stat_cpu("cpu  10 0 5 85 0\n"), (10 + 5, 100))

    def test_invalid(self):
        self.assertIsNone(probe_core.parse_proc_stat_cpu("cpu  a b c d\n"))
        self.assertIsNone(probe_core.parse_proc_stat_cpu("intr 1 2\n"))
        self.assertIsNone(probe_core.parse_proc_stat_cpu("cpu  1 2\n"))  # 列不足
        self.assertIsNone(probe_core.parse_proc_stat_cpu(None))

    def test_usage_from_snapshots(self):
        self.assertEqual(probe_core.cpu_usage_pct_from((100, 200), (150, 300)), 50.0)
        self.assertIsNone(probe_core.cpu_usage_pct_from(None, (150, 300)))
        self.assertIsNone(probe_core.cpu_usage_pct_from((100, 200), None))
        self.assertIsNone(probe_core.cpu_usage_pct_from((100, 200), (100, 200)))  # Δtotal=0
        self.assertIsNone(probe_core.cpu_usage_pct_from((100, 200), (90, 199)))   # Δtotal<0
        # busy 增幅超过 total（理论不应出现）→ 钳 100
        self.assertEqual(probe_core.cpu_usage_pct_from((100, 200), (300, 250)), 100.0)
        # busy 回绕（负差）→ 钳 0
        self.assertEqual(probe_core.cpu_usage_pct_from((100, 200), (50, 300)), 0.0)


class TestOtherParsers(unittest.TestCase):
    def test_cpuinfo_model(self):
        self.assertEqual(probe_core.parse_cpuinfo_model(CPUINFO),
                         "Intel(R) Xeon(R) Silver 4114 CPU @ 2.20GHz")
        self.assertIsNone(probe_core.parse_cpuinfo_model("processor : 0\nHardware\t: ARM\n"))
        self.assertIsNone(probe_core.parse_cpuinfo_model(None))

    def test_cpuinfo_freq_mean(self):
        self.assertEqual(probe_core.parse_cpuinfo_freq_mhz(CPUINFO), 2200.0)  # (2199.555+2200.445)/2
        self.assertIsNone(probe_core.parse_cpuinfo_freq_mhz("model name : x\n"))
        self.assertIsNone(probe_core.parse_cpuinfo_freq_mhz("cpu MHz\t\t: junk\n"))

    def test_loadavg(self):
        out = probe_core.parse_loadavg(LOADAVG)
        self.assertEqual((out["load1"], out["load5"], out["load15"]), (0.52, 0.40, 0.36))
        out2 = probe_core.parse_loadavg("0.50 0.40 garbage\n")
        self.assertEqual((out2["load1"], out2["load5"], out2["load15"]), (0.5, 0.4, None))
        out3 = probe_core.parse_loadavg(None)
        self.assertEqual(out3, {"load1": None, "load5": None, "load15": None})

    def test_meminfo(self):
        mi = probe_core.parse_meminfo(MEMINFO)
        self.assertEqual(mi["mem_total_kib"], 65536000)
        self.assertEqual(mi["mem_available_kib"], 24000000)
        self.assertEqual(mi["swap_total_kib"], 2097148)
        self.assertEqual(mi["swap_free_kib"], 1048576)
        self.assertIsNone(probe_core.parse_meminfo("junk")["mem_total_kib"])

    def test_uptime(self):
        self.assertEqual(probe_core.parse_uptime_s(UPTIME), 123456.8)
        self.assertIsNone(probe_core.parse_uptime_s("x y\n"))
        self.assertIsNone(probe_core.parse_uptime_s(""))

    def test_temp_thermal_preferred(self):
        tmp = tempfile.mkdtemp()
        try:
            write(os.path.join(tmp, "class/thermal/thermal_zone0/temp"), "46000\n")
            write(os.path.join(tmp, "class/thermal/thermal_zone1/temp"), "51000\n")
            write(os.path.join(tmp, "class/hwmon/hwmon0/temp1_input"), "99000\n")
            self.assertEqual(probe_core.collect_cpu_temp_c(tmp), 51.0)  # thermal 优先，取最大
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_temp_hwmon_fallback_and_outlier_reject(self):
        tmp = tempfile.mkdtemp()
        try:
            write(os.path.join(tmp, "class/hwmon/hwmon1/temp1_input"), "-40000\n")  # 哨兵值剔除
            write(os.path.join(tmp, "class/hwmon/hwmon1/temp2_input"), "63500\n")
            self.assertEqual(probe_core.collect_cpu_temp_c(tmp), 63.5)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_temp_absent_none(self):
        tmp = tempfile.mkdtemp()
        try:
            self.assertIsNone(probe_core.collect_cpu_temp_c(tmp))
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


class TestHostSampler(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.proc = os.path.join(self.tmp, "proc")
        self.sysroot = os.path.join(self.tmp, "sys")
        write(os.path.join(self.proc, "stat"), STAT_1)
        write(os.path.join(self.proc, "cpuinfo"), CPUINFO)
        write(os.path.join(self.proc, "loadavg"), LOADAVG)
        write(os.path.join(self.proc, "meminfo"), MEMINFO)
        write(os.path.join(self.proc, "uptime"), UPTIME)
        write(os.path.join(self.sysroot, "class/thermal/thermal_zone0/temp"), "55000\n")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _sampler(self):
        return probe_core.HostSampler(proc_root=self.proc, sys_root=self.sysroot)

    def test_first_call_usage_null_then_delta(self):
        s = self._sampler()
        h1 = s.sample()
        self.assertIsNone(h1["cpu_usage_pct"])  # 无双采样前像 → null（不阻塞补采）
        # 跨 tick：busy 157→334？（STAT_2: total=200+40+60+800+20+10+4=1134, idle=820, busy=314）
        # Δbusy=314−157=157, Δtotal=1134−567=567 → 27.7%
        write(os.path.join(self.proc, "stat"), STAT_2)
        h2 = s.sample()
        self.assertEqual(h2["cpu_usage_pct"], round(157 * 100.0 / 567, 1))

    def test_full_shape_and_values(self):
        h = self._sampler().sample()
        self.assertEqual(set(h.keys()), set(probe_core.HOST_KEYS))
        self.assertEqual(h["cpu_model"], "Intel(R) Xeon(R) Silver 4114 CPU @ 2.20GHz")
        self.assertEqual(h["cpu_freq_mhz"], 2200.0)
        self.assertEqual((h["load1"], h["load5"], h["load15"]), (0.52, 0.40, 0.36))
        self.assertEqual(h["mem_total_kib"], 65536000)
        self.assertEqual(h["mem_available_kib"], 24000000)
        self.assertEqual(h["mem_used_kib"], 65536000 - 24000000)
        self.assertEqual(h["swap_used_kib"], 2097148 - 1048576)
        self.assertEqual(h["uptime_s"], 123456.8)
        self.assertEqual(h["cpu_temp_c"], 55.0)

    def test_sysfs_khz_preferred_over_cpuinfo(self):
        write(os.path.join(self.sysroot, "devices/system/cpu/cpu0/cpufreq/scaling_cur_khz"),
              "1200000\n")
        h = self._sampler().sample()
        self.assertEqual(h["cpu_freq_mhz"], 1200.0)

    def test_missing_proc_all_null_no_raise(self):
        empty = tempfile.mkdtemp()
        try:
            h = probe_core.HostSampler(proc_root=os.path.join(empty, "proc"),
                                       sys_root=os.path.join(empty, "sys")).sample()
            self.assertEqual(set(h.keys()), set(probe_core.HOST_KEYS))
            for k in probe_core.HOST_KEYS:
                if k == "hostname":  # r6b：hostname 走 socket，不依赖 /proc 夹具
                    continue
                self.assertIsNone(h[k], "expected null for %s, got %r" % (k, h[k]))
        finally:
            shutil.rmtree(empty, ignore_errors=True)

    def test_unreadable_path_treated_null(self):
        # 以目录冒充文件：open 抛 IsADirectoryError/PermissionError（均属 OSError）→ 宽容 null
        bogus = os.path.join(self.tmp, "proc2")
        os.makedirs(os.path.join(bogus, "stat"), exist_ok=True)
        h = probe_core.HostSampler(proc_root=bogus, sys_root=self.sysroot).sample()
        self.assertIsNone(h["cpu_usage_pct"])
        self.assertIsNone(h["uptime_s"])

    def test_mem_available_missing_used_null(self):
        text = "MemTotal:  1000 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n"
        write(os.path.join(self.proc, "meminfo"), text)
        h = self._sampler().sample()
        self.assertIsNone(h["mem_used_kib"])   # used=total−available，available 缺 → null
        self.assertEqual(h["mem_available_kib"], None)
        self.assertEqual(h["swap_used_kib"], 0)  # 无 swap：total−free=0（非 null）

    def test_garbage_files_null(self):
        for name in ("stat", "cpuinfo", "loadavg", "meminfo", "uptime"):
            write(os.path.join(self.proc, name), "\x00\x01 nonsense\n")
        h = self._sampler().sample()
        self.assertIsNone(h["cpu_usage_pct"])
        self.assertIsNone(h["cpu_model"])
        self.assertIsNone(h["load1"])
        self.assertIsNone(h["mem_total_kib"])
        self.assertIsNone(h["uptime_s"])
        self.assertEqual(h["cpu_temp_c"], 55.0)  # sys 未受影响


class TestFrameWiring(unittest.TestCase):
    def _probe(self):
        env = probe_core.env_from_os({"SM75_PANEL_URL": ""})
        adapter = type("A", (), {"collect": lambda self, u, k, s: {"capabilities": {}},
                                 "new_state": lambda self: {}})()
        return probe_core.Probe(env, adapter, log=lambda *a: None)

    def test_frame_has_host_object_with_all_keys(self):
        f = self._probe().build_frame([], [])
        self.assertIn("host", f)
        self.assertIsInstance(f["host"], dict)
        self.assertEqual(set(f["host"].keys()), set(probe_core.HOST_KEYS))
        # json 可序列化（上报前不再加工）
        self.assertIn('"host"', probe_core.json.dumps(f, ensure_ascii=False))

    def test_host_sampling_does_not_raise_on_real_proc(self):
        # 真 /proc（Linux 容器）或无 /proc（Windows 开发机）都必须整帧产出
        p = self._probe()
        f1 = p.build_frame([], [])
        f2 = p.build_frame([], [])  # 第二次含 usage 差值路径
        for f in (f1, f2):
            self.assertEqual(set(f["host"].keys()), set(probe_core.HOST_KEYS))


if __name__ == "__main__":
    unittest.main(verbosity=2)
