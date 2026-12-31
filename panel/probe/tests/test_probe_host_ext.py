#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""主机指标增补单测（r6b）：host 顶层追加 hostname／net_rx_kib_s／net_tx_kib_s／disk[]——

/proc/net/dev 解析（排除 lo、tx 偏移 8）与跨 tick 速率（无 dt、除零、回绕负差→null）、
/proc/mounts＋statvfs 磁盘列表（虚拟/网络 fs 排除、设备去重、≤8 上限、df 口径 used_pct、
statvfs 失败跳过、缺失→None／无有效项→[] 一致语义）、octal 转义挂载点、hostname 形状、
帧接线 17 键与 normalizeHost（面板 v37）白名单对齐、NaN/Inf 守卫。

运行：python3 -I tests/test_probe_host_ext.py。零依赖 stdlib；statvfs 注入夹具不触真实磁盘。
"""
import collections
import math
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PROBE_DIR = os.path.dirname(HERE)
sys.path.insert(0, PROBE_DIR)

import probe_core  # noqa: E402

NETDEV = """Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 111111    999    0    0    0     0          0         0   222222    888    0    0    0     0       0          0
  eth0: 1000000   5000   0    0    0     0          0         0   300000   2000   0    0    0     0       0          0
  eth1: 500000    2500   0    0    0     0          0         0   200000   1000   0    0    0     0       0          0
"""

St = collections.namedtuple("St", "f_bsize f_frsize f_blocks f_bfree f_bavail")


def mk_statvfs(total_k, free_k, avail_k):
    # frsize=1024 → 块数即 KiB
    return lambda path: St(1024, 1024, total_k, free_k, avail_k)


class TestHostname(unittest.TestCase):
    def test_shape(self):
        h = probe_core.collect_hostname()
        self.assertIsInstance(h, str)
        self.assertTrue(h)


class TestNetDev(unittest.TestCase):
    def test_totals_exclude_lo(self):
        self.assertEqual(probe_core.parse_netdev_totals(NETDEV), (1500000, 500000))

    def test_no_valid_lines(self):
        self.assertIsNone(probe_core.parse_netdev_totals("lo: 1 2 3\n"))
        self.assertIsNone(probe_core.parse_netdev_totals(None))
        self.assertIsNone(probe_core.parse_netdev_totals("junk without colon\n"))

    def test_short_row_skipped(self):
        text = NETDEV + "  wlan0: 10 20 30\n"
        self.assertEqual(probe_core.parse_netdev_totals(text), (1500000, 500000))

    def test_rate_delta(self):
        prev = (1000.0, 1000000, 500000)
        cur = (3000000, 1500000)
        rx, tx = probe_core.net_rate_kib_s(prev, cur, 2.0)
        self.assertEqual(rx, round(2000000 / 2.0 / 1024, 1))  # 976.6
        self.assertEqual(tx, round(1000000 / 2.0 / 1024, 1))  # 488.3

    def test_rate_guard_first_frame_zero_dt_wraparound(self):
        self.assertEqual(probe_core.net_rate_kib_s(None, (1, 1), 1.0), (None, None))
        self.assertEqual(probe_core.net_rate_kib_s((0.0, 1, 1), None, 1.0), (None, None))
        self.assertEqual(probe_core.net_rate_kib_s((0.0, 1, 1), (2, 2), 0), (None, None))
        # 计数回绕（负差）→ null
        self.assertEqual(probe_core.net_rate_kib_s((0.0, 5, 5), (3, 9), 1.0), (None, None))


class TestHostSamplerNet(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.proc = os.path.join(self.tmp, "proc")
        os.makedirs(os.path.join(self.proc, "net"), exist_ok=True)
        with open(os.path.join(self.proc, "net", "dev"), "w", encoding="utf-8") as f:
            f.write(NETDEV)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_first_null_second_zero_negative_null_rebase(self):
        s = probe_core.HostSampler(proc_root=self.proc, sys_root=os.path.join(self.tmp, "sys"))
        h1 = s.sample()
        self.assertIsNone(h1["net_rx_kib_s"])   # 首帧无前像
        self.assertIsNone(h1["net_tx_kib_s"])
        h2 = s.sample()                          # 同文件 Δ=0 → 确定性 0.0
        self.assertEqual(h2["net_rx_kib_s"], 0.0)
        self.assertEqual(h2["net_tx_kib_s"], 0.0)
        # 计数回退（模拟网卡增删/回绕）→ 本帧 null 且重基线；下帧恢复 0.0
        s._prev_net = (s._prev_net[0] - 1.0, s._prev_net[1] + 10 ** 7, s._prev_net[2] + 10 ** 7)
        h3 = s.sample()
        self.assertIsNone(h3["net_rx_kib_s"])
        self.assertIsNone(h3["net_tx_kib_s"])
        h4 = s.sample()
        self.assertEqual(h4["net_rx_kib_s"], 0.0)

    def test_missing_netdev_null(self):
        s = probe_core.HostSampler(proc_root=os.path.join(self.tmp, "void"),
                                   sys_root=os.path.join(self.tmp, "sys"))
        h = s.sample()
        self.assertIsNone(h["net_rx_kib_s"])
        self.assertIsNone(h["net_tx_kib_s"])
        self.assertIsNone(s._prev_net)


class TestDisk(unittest.TestCase):
    MOUNTS = "\n".join([
        "/dev/nvme0n1p2 / ext4 rw 0 0",
        "/dev/nvme0n1p2 /home ext4 rw 0 0",          # 同设备重复 → 去重
        "proc /proc proc rw 0 0",                      # 虚拟排除
        "sysfs /sys sysfs rw 0 0",
        "devtmpfs /dev devtmpfs rw 0 0",
        "tmpfs /run tmpfs rw 0 0",
        "cgroup2 /sys/fs/cgroup cgroup2 rw 0 0",
        "overlay /var/lib/docker/overlay2 overlay rw 0 0",
        "server:/share /mnt/nas nfs rw 0 0",           # 网络 fs 排除
        "/dev/sda1 /mnt/data xfs rw 0 0",
        "/dev/sdb1 /mnt/esc\\040dir ext4 rw 0 0",       # 转义挂载点
        "/dev/sdd9 /etc/hosts ext4 rw 0 0",             # docker bind 三件套排除
        "/dev/sdd9 /etc/resolv.conf ext4 rw 0 0",
    ]) + "\n"

    def _proc(self, text):
        tmp = tempfile.mkdtemp()
        os.makedirs(os.path.join(tmp, "proc"))
        with open(os.path.join(tmp, "proc", "mounts"), "w", encoding="utf-8") as f:
            f.write(text)
        return tmp

    def test_dedupe_exclude_pct(self):
        tmp = self._proc(self.MOUNTS)
        try:
            sizes = {"/": (100000, 40000, 30000), "/mnt/data": (200000, 100000, 90000),
                     "/mnt/esc dir": (50000, 49000, 40000)}

            def fake(path):
                t, f_, a = sizes[path]
                return St(1024, 1024, t, f_, a)
            disk = probe_core.collect_disk(os.path.join(tmp, "proc"), statvfs=fake)
            # /etc/hosts·/etc/resolv.conf（EXCLUDED_MOUNTS）不入列；其余顺序与去重稳定
            self.assertEqual([d["mount"] for d in disk], ["/", "/mnt/data", "/mnt/esc dir"])
            root = disk[0]
            self.assertEqual(root["total_kib"], 100000)
            self.assertEqual(root["used_kib"], 60000)   # total−free
            self.assertEqual(root["avail_kib"], 30000)
            self.assertEqual(root["used_pct"], round(60000 * 100.0 / 90000, 1))  # df 口径
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_statvfs_error_skips_entry(self):
        tmp = self._proc(self.MOUNTS)
        try:
            def boom(path):
                raise OSError("permission denied")
            self.assertEqual(probe_core.collect_disk(os.path.join(tmp, "proc"), statvfs=boom), [])
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_zero_capacity_skipped(self):
        tmp = self._proc("/dev/z0 /mnt/z0 ext4 rw 0 0\n/dev/z1 /mnt/z1 ext4 rw 0 0\n")
        try:
            seq = iter([St(1024, 1024, 0, 0, 0), St(1024, 1024, 100, 50, 40)])
            disk = probe_core.collect_disk(os.path.join(tmp, "proc"), statvfs=lambda p: next(seq))
            self.assertEqual([d["mount"] for d in disk], ["/mnt/z1"])
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_max_8(self):
        lines = "\n".join("/dev/sd%d /mnt/d%d ext4 rw 0 0" % (i, i) for i in range(10)) + "\n"
        tmp = self._proc(lines)
        try:
            disk = probe_core.collect_disk(os.path.join(tmp, "proc"),
                                           statvfs=lambda p: St(1024, 1024, 1000, 500, 400))
            self.assertEqual(len(disk), 8)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_mounts_missing_none_empty_array_after_filter(self):
        tmp = self._proc("proc /proc proc rw 0 0\n")
        try:
            self.assertEqual(probe_core.collect_disk(os.path.join(tmp, "proc"),
                                                     statvfs=lambda p: St(1, 1, 1, 0, 0)), [])
            self.assertIsNone(probe_core.collect_disk(os.path.join(tmp, "void"), statvfs=lambda p: None))
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


class TestSamplerShape(unittest.TestCase):
    def test_host_17_keys_ext_fields_types(self):
        tmp = tempfile.mkdtemp()
        try:
            proc = os.path.join(tmp, "proc")
            os.makedirs(os.path.join(proc, "net"))
            with open(os.path.join(proc, "mounts"), "w", encoding="utf-8") as f:
                f.write("/dev/vda1 / ext4 rw 0 0\nproc /proc proc rw 0 0\n")
            with open(os.path.join(proc, "net", "dev"), "w", encoding="utf-8") as f:
                f.write(NETDEV)
            s = probe_core.HostSampler(proc_root=proc, sys_root=os.path.join(tmp, "sys"),
                                       statvfs=lambda p: St(1024, 1024, 1000, 400, 500))
            h = s.sample()
            self.assertEqual(len(probe_core.HOST_KEYS), 17)
            self.assertEqual(set(h.keys()), set(probe_core.HOST_KEYS))
            self.assertIsInstance(h["hostname"], str)
            self.assertIsNone(h["net_rx_kib_s"])  # 首帧
            self.assertIsInstance(h["disk"], list)
            self.assertEqual(h["disk"][0]["mount"], "/")
            self.assertEqual(h["disk"][0]["used_pct"], round(600 * 100.0 / 1100, 1))
            for v in list(h.values()):
                if isinstance(v, float):
                    self.assertTrue(math.isfinite(v))
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


class TestFrameWiring(unittest.TestCase):
    def test_frame_host_matches_normalize_host_whitelist(self):
        # 面板 v37 probe-summary.mjs normalizeHost：cpu_model/hostname＋HOST_NUM_KEYS 14＋disk
        v37_keys = {"cpu_model", "hostname", "disk"} | {
            "cpu_freq_mhz", "cpu_usage_pct", "load1", "load5", "load15",
            "mem_total_kib", "mem_used_kib", "mem_available_kib",
            "swap_total_kib", "swap_used_kib", "uptime_s", "cpu_temp_c",
            "net_rx_kib_s", "net_tx_kib_s"}
        self.assertEqual(set(probe_core.HOST_KEYS), v37_keys)

    def test_frame_has_ext_keys(self):
        env = probe_core.env_from_os({"SM75_PANEL_URL": ""})
        adapter = type("A", (), {"collect": lambda self, u, k, s: {"capabilities": {}},
                                 "new_state": lambda self: {}})()
        p = probe_core.Probe(env, adapter, log=lambda *a: None)
        f = p.build_frame([], [])
        self.assertEqual(set(f["host"].keys()), set(probe_core.HOST_KEYS))
        for k in ("hostname", "net_rx_kib_s", "net_tx_kib_s", "disk"):
            self.assertIn(k, f["host"])
        probe_core.json.dumps(f, ensure_ascii=False)


if __name__ == "__main__":
    unittest.main(verbosity=2)
