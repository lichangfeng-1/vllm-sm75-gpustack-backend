#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""帧字段单测：gpus 全卡不过滤＋gpu_ids 本行标记（PSTATE_GPUS，无则 null）＋gpus_scope=container、
ssd_kv/cacheSeconds 契约、engine_url 非回环派生、启动竞态不刷「抓取失败」。

r4 契约变更（用户 2026-12-28 否 r3 过滤）：容器读到几卡显示几卡（8），gpu_ids 标记本行用卡。
预期值已按 r4 新契约改写（原 r3 过滤断言废止，注明于各用例）。

运行：python3 -I tests/test_probe_frame_fields.py（在 probe/ 目录上级或任意 cwd，自动定位）。
零依赖 stdlib；不触 GPU/网络。
"""
import json
import os
import sys
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PROBE_DIR = os.path.dirname(HERE)
sys.path.insert(0, PROBE_DIR)

import probe_core  # noqa: E402
import adapters_vllm  # noqa: E402

FIXTURE = os.path.join(HERE, "sample_rt_metrics_r3.txt")
OLD_FIXTURE = os.path.join(HERE, "sample_vllm_metrics.txt")


class TestRowGpus(unittest.TestCase):
    def test_parse(self):
        self.assertEqual(probe_core.parse_row_gpus("4,5,6,7"), {4, 5, 6, 7})
        self.assertEqual(probe_core.parse_row_gpus(" 0 ,1,2, 3 "), {0, 1, 2, 3})
        self.assertIsNone(probe_core.parse_row_gpus(""))
        self.assertIsNone(probe_core.parse_row_gpus(None))
        self.assertIsNone(probe_core.parse_row_gpus("a,b"))

    def test_filter(self):
        # r4：filter_gpus 保留为纯工具函数（主采样路径已不调用）；行为不变，防误删
        rows = [{"index": i} for i in range(8)]
        self.assertEqual([g["index"] for g in probe_core.filter_gpus(rows, {4, 5, 6, 7})], [4, 5, 6, 7])
        self.assertEqual([g["index"] for g in probe_core.filter_gpus(rows, {0, 1, 2, 3})], [0, 1, 2, 3])
        self.assertEqual(len(probe_core.filter_gpus(rows, None)), 8)
        # 交集语义：行号越界不报错、只取交集
        self.assertEqual(probe_core.filter_gpus(rows, {7, 9}), [{"index": 7}])


class TestEngineUrl(unittest.TestCase):
    def test_explicit_nonloopback_wins(self):
        self.assertEqual(
            probe_core.derive_engine_url("http://192.0.2.10:40002", "http://192.0.2.10:1615/api/x", "40002"),
            "http://192.0.2.10:40002")

    def test_missing_uses_panel_host(self):
        url = probe_core.derive_engine_url("", "http://192.0.2.10:1615/api/engine/v1/report", "40002")
        self.assertEqual(url, "http://192.0.2.10:40002")

    def test_explicit_loopback_preserved(self):
        # 旧契约：显式设置的 SM75_ENGINE_URL（含回环，共享 netns/本地 mock 合法）原样保留
        url = probe_core.derive_engine_url("http://127.0.0.1:8000", "http://192.0.2.10:1615/api/x", "40000")
        self.assertEqual(url, "http://127.0.0.1:8000")

    def test_worker_ip_fallback(self):
        url = probe_core.derive_engine_url("", "", "40002", worker_ip="192.168.9.9")
        self.assertEqual(url, "http://192.168.9.9:40002")

    def test_nothing_available_keeps_loopback(self):
        # 无面板/无 worker IP 的本地 dry-run：保留旧默认（可达性由上层 env 决定）
        url = probe_core.derive_engine_url("", "", None, worker_ip=None)
        self.assertTrue(url.startswith("http://127.0.0.1:"))

    def test_env_from_os_row_and_url(self):
        env = probe_core.env_from_os({
            "SM75_PANEL_URL": "http://192.0.2.10:1615/api/engine/v1/report",
            "SM75_ENGINE_PORT": "40002",
            "PSTATE_GPUS": "4,5,6,7",
        })
        self.assertEqual(env["row_gpus"], {4, 5, 6, 7})
        self.assertEqual(env["engine_url"], "http://192.0.2.10:40002")


class TestFrameFields(unittest.TestCase):
    def _probe(self, row_gpus):
        env = probe_core.env_from_os({
            "PSTATE_GPUS": ",".join(str(i) for i in sorted(row_gpus)) if row_gpus else "",
            "SM75_PANEL_URL": "",
        })
        adapter = type("A", (), {"collect": lambda self, u, k, s: {
            "model": "m", "capabilities": {}, "ssd_kv": {"used_bytes": 0.0, "quota_bytes": 0.0,
                                                          "active": False, "source": "engine:/metrics sm75_ssd_kv_*"},
            "cache_seconds": 45.0},
            "new_state": lambda self: {}})()
        p = probe_core.Probe(env, adapter, log=lambda *a: None)
        rows = [{"index": i, "util": 0} for i in range(8)]
        # r4：不再 filter——全 8 行直传（NVML 可见即上报）
        events = [{"type": "pstate_change", "gpu": 5}, {"type": "pstate_change", "gpu": 1}]
        return p.build_frame(rows, events)

    def test_row_mark_fields(self):
        # r4 新契约：gpus 全 8 卡不过滤；gpu_ids＝PSTATE_GPUS 本行卡；scope=container
        frame = self._probe({4, 5, 6, 7})
        self.assertEqual(frame["gpus_scope"], "container")
        self.assertEqual(frame["gpu_ids"], [4, 5, 6, 7])
        self.assertEqual([g["index"] for g in frame["gpus"]], [0, 1, 2, 3, 4, 5, 6, 7])
        self.assertEqual([e["gpu"] for e in frame["events"]], [5, 1])
        self.assertEqual(frame["cacheSeconds"], 45.0)
        self.assertIsInstance(frame["ssd_kv"], dict)
        self.assertFalse(frame["ssd_kv"]["active"])

    def test_container_scope_no_env(self):
        # 无 PSTATE_GPUS：gpus 仍全 8 卡，gpu_ids=null（不虚构本行归属）
        frame = self._probe(None)
        self.assertEqual(frame["gpus_scope"], "container")
        self.assertIsNone(frame["gpu_ids"])
        self.assertEqual([g["index"] for g in frame["gpus"]], [0, 1, 2, 3, 4, 5, 6, 7])

    def test_no_nvml_marks_row_ids(self):
        # NVML 不可用 gpus=[]：gpu_ids 仍按 env 标出本行卡（与 r3 废止的 [] 预期相反）
        env = probe_core.env_from_os({"PSTATE_GPUS": "0,1,2,3"})
        adapter = type("A", (), {"collect": lambda self, u, k, s: {"capabilities": {}},
                                 "new_state": lambda self: {}})()
        p = probe_core.Probe(env, adapter, log=lambda *a: None)
        frame = p.build_frame([], [])
        self.assertEqual(frame["gpus"], [])
        self.assertEqual(frame["gpu_ids"], [0, 1, 2, 3])
        self.assertEqual(frame["gpus_scope"], "container")
        self.assertIsNone(frame["ssd_kv"])
        self.assertIsNone(frame["cacheSeconds"])


class TestAdapterMetrics(unittest.TestCase):
    def _collect_with(self, fixture_path, seconds_between=45.0):
        text = open(fixture_path, encoding="utf-8").read()
        logs = []
        adapters_vllm.fetch_metrics = lambda *a, **k: text  # monkeypatch（仅本进程）
        ad = adapters_vllm.VllmAdapter(log=lambda *a: logs.append(" ".join(map(str, a))))
        state = ad.new_state()
        ad.collect("http://x", "", state)
        # 注入更早的窗口快照（前缀计数更小），得到确定 dt≈seconds_between 且 Δq>0
        if state["window"].snaps:
            t0, s0 = state["window"].snaps[0]
            old = dict(s0)
            old["prefix_hits"] = s0.get("prefix_hits", 0.0) - 1000.0
            old["prefix_queries"] = s0.get("prefix_queries", 0.0) - 1000.0
            state["window"].snaps.insert(0, (t0 - seconds_between, old))
        out = ad.collect("http://x", "", state)
        return out, logs

    def test_ssd_kv_present_not_fabricated(self):
        out, _ = self._collect_with(FIXTURE)
        ssd = out["ssd_kv"]
        self.assertIsNotNone(ssd)
        self.assertEqual(ssd["used_bytes"], 0.0)
        self.assertEqual(ssd["quota_bytes"], 0.0)
        self.assertFalse(ssd["active"])
        self.assertNotIn("restore_bytes_total", ssd)  # 指标族缺失→键不出
        self.assertIn("ssd_kv", out["capabilities"]["fields"])

    def test_cache_seconds_and_hit(self):
        out, _ = self._collect_with(FIXTURE)
        self.assertIsNotNone(out["cache_seconds"])
        self.assertTrue(40.0 <= out["cache_seconds"] <= 50.0, out["cache_seconds"])
        self.assertEqual(out["prefix_cache_hit_pct"], 100.0)  # 注入同值快照：Δh=Δq → 100%
        self.assertIn("cache_seconds", out["capabilities"]["fields"])

    def test_single_sample_no_cache_seconds(self):
        text = open(FIXTURE, encoding="utf-8").read()
        adapters_vllm.fetch_metrics = lambda *a, **k: text
        ad = adapters_vllm.VllmAdapter(log=lambda *a: None)
        state = ad.new_state()
        out = ad.collect("http://x", "", state)
        self.assertIsNone(out["cache_seconds"])
        self.assertIsNone(out["prefix_cache_hit_pct"])

    def test_ssd_absent_family_is_none(self):
        text = open(OLD_FIXTURE, encoding="utf-8").read()
        if "sm75_ssd_kv" in text:
            self.skipTest("旧夹具含 sm75_ssd_kv，不适用缺席断言")
        adapters_vllm.fetch_metrics = lambda *a, **k: text
        ad = adapters_vllm.VllmAdapter(log=lambda *a: None)
        out = ad.collect("http://x", "", ad.new_state())
        self.assertIsNone(out["ssd_kv"])

    def test_startup_race_no_failure_spam(self):
        logs = []

        def boom(*a, **k):
            raise OSError("Connection refused")
        adapters_vllm.fetch_metrics = boom
        ad = adapters_vllm.VllmAdapter(log=lambda *a: logs.append(" ".join(map(str, a))))
        state = ad.new_state()
        for _ in range(30):  # 模拟 60s 启动窗口（2s tick）
            ad.collect("http://x", "", state)
        joined = "\n".join(logs)
        self.assertNotIn("抓取失败", joined)  # 判据：旧错误签名必须消失
        self.assertEqual(sum(1 for l in logs if "未就绪" in l), 1)  # 只报一次

    def test_post_ready_failure_rate_limited(self):
        logs = []
        state = None
        seq = iter([open(FIXTURE, encoding="utf-8").read()] + [None] * 10)

        def flaky(*a, **k):
            v = next(seq)
            if v is None:
                raise OSError("boom")
            return v
        adapters_vllm.fetch_metrics = flaky
        ad = adapters_vllm.VllmAdapter(log=lambda *a: logs.append(" ".join(map(str, a))))
        state = ad.new_state()
        ad.collect("http://x", "", state)  # ever_ok=True
        for _ in range(10):
            ad.collect("http://x", "", state)
        fail_lines = [l for l in logs if "抓取异常" in l]
        self.assertEqual(len(fail_lines), 1)  # 60s 限频
        self.assertNotIn("抓取失败", "\n".join(logs))


if __name__ == "__main__":
    # 恢复被 monkeypatch 的 fetch_metrics 由各用例自行覆盖；串行执行足够
    unittest.main(verbosity=2)
