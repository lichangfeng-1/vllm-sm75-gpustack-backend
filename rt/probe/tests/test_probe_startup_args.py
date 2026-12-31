#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""启动参数单测（r5）：SM75_PROBE_INTERVAL_S 钳制 [0.5,4]（r6c 起下限 0.5）＋engine.startup 启动参数白名单。

覆盖：
  1) clamp_interval_s：0/0.25→0.5、5/999→4、0.5/2.5 原样、非法/空/NaN→2、越界与非法各写一行日志（r6c 起下限 0.5）；
  2) env_from_os：钳制值进 env 与帧 probe.interval_s；
  3) parse_startup_argv：--k=v 与 --k v、别名归一（--tp/--tensor-parallel-size 同键）、
     缺失→null、负数值（--max-model-len -1）、纯开关、model/draft-model basename、--api-key 脱敏；
  4) collect_startup_tokens：proc1 优先（monkeypatch）、env 回退、双缺→None；
  5) 帧集成：engine.startup 出现在帧内；无源→null；PROBE_VERSION 仍 1.1.0（加字段不加版本）。

运行：python3 -I tests/test_probe_startup_args.py（自动定位 probe 目录；零依赖 stdlib；不触 GPU/网络）。
"""
import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PROBE_DIR = os.path.dirname(HERE)
sys.path.insert(0, PROBE_DIR)

import probe_core  # noqa: E402


def mklog():
    lines = []
    return lines, (lambda *a: lines.append(" ".join(str(x) for x in a)))


class StubAdapter:
    def new_state(self):
        return {}

    def collect(self, u, k, s):
        return {"model": None, "capabilities": {}}


class TestIntervalClamp(unittest.TestCase):
    def test_clamp_boundaries(self):
        l, log = mklog()
        self.assertEqual(probe_core.clamp_interval_s("0", log=log), 0.5)
        self.assertEqual(probe_core.clamp_interval_s("0.25", log=log), 0.5)
        # r6c：0.5 起为界内，原样生效（面板 0.5s 轮询依赖）
        self.assertEqual(probe_core.clamp_interval_s("0.5", log=log), 0.5)
        self.assertEqual(probe_core.clamp_interval_s("5", log=log), 4.0)
        self.assertEqual(probe_core.clamp_interval_s("999", log=log), 4.0)
        self.assertEqual(probe_core.clamp_interval_s("1", log=log), 1.0)
        self.assertEqual(probe_core.clamp_interval_s("4", log=log), 4.0)
        # 界内原样
        self.assertEqual(probe_core.clamp_interval_s("2.5", log=log), 2.5)
        self.assertEqual(probe_core.clamp_interval_s(3, log=log), 3.0)
        self.assertTrue(all("clamped" in x for x in l), l)

    def test_invalid_defaults(self):
        l, log = mklog()
        self.assertEqual(probe_core.clamp_interval_s("abc", log=log), 2.0)
        self.assertEqual(probe_core.clamp_interval_s("", log=log), 2.0)
        self.assertEqual(probe_core.clamp_interval_s(None, log=log), 2.0)
        self.assertEqual(probe_core.clamp_interval_s(float("nan"), log=log), 2.0)
        self.assertTrue(any("invalid" in x for x in l), l)

    def test_env_and_frame(self):
        l, log = mklog()
        env = probe_core.env_from_os({"SM75_PROBE_INTERVAL_S": "9"})
        self.assertEqual(env["interval_s"], 4.0)
        p = probe_core.Probe(env, StubAdapter(), log=log)
        f = p.build_frame([], [])
        self.assertEqual(f["probe"]["interval_s"], 4.0)
        self.assertEqual(f["probe"]["version"], probe_core.PROBE_VERSION)

    def test_env_invalid(self):
        env = probe_core.env_from_os({"SM75_PROBE_INTERVAL_S": "fast"})
        self.assertEqual(env["interval_s"], 2.0)
        env2 = probe_core.env_from_os({})
        self.assertEqual(env2["interval_s"], 2.0)


class TestStartupParse(unittest.TestCase):
    REAL_ARGV = [
        "--model", "/models/Muse-Glimmer-30B-NVFP4",
        "--host", "192.0.2.10", "--port", "40000",
        "--served-model-name", "muse_tp4",
        "--arch=muse_glimmer", "--quant=nvfp4", "--kv-cache-dtype=fp8",
        "--tensor-parallel-size=4", "--ep=1", "--dcp=1",
        "--max-model-len=-1", "--max-num-seqs=8",
    ]

    def test_real_argv(self):
        st = probe_core.parse_startup_argv(self.REAL_ARGV)
        self.assertIsNotNone(st)
        self.assertEqual(st["arch"], "muse_glimmer")
        self.assertEqual(st["quant"], "nvfp4")
        self.assertEqual(st["kv_cache_dtype"], "fp8")
        self.assertEqual(st["tp"], 4)
        self.assertEqual(st["ep"], 1)
        self.assertEqual(st["dcp"], 1)
        self.assertEqual(st["max_model_len"], -1)
        self.assertEqual(st["max_num_seqs"], 8)
        self.assertEqual(st["served_model_name"], "muse_tp4")
        self.assertEqual(st["model_path_basename"], "Muse-Glimmer-30B-NVFP4")
        self.assertIsNone(st["dp"])
        self.assertIsNone(st["spec_method"])
        self.assertIsNone(st["draft_model_basename"])
        self.assertIsNone(st["gpu_memory_utilization"])
        self.assertIsNone(st["prefill_chunk_12k"])
        # 白名单外不出现
        self.assertFalse(any("host" in a or "port" in a for a in st["args"]), st["args"])

    def test_space_and_eq_forms(self):
        a = probe_core.parse_startup_argv(["--tp", "4", "--arch=muse_glimmer"])
        b = probe_core.parse_startup_argv(["--tp=4", "--arch", "muse_glimmer"])
        self.assertEqual(a["tp"], 4)
        self.assertEqual(a["arch"], "muse_glimmer")
        self.assertEqual(b["tp"], 4)
        self.assertEqual(b["arch"], "muse_glimmer")

    def test_alias_normalization(self):
        pairs = [
            ("--tp", "tp"), ("--tensor-parallel-size", "tp"),
            ("--ep", "ep"), ("--expert-parallel-size", "ep"),
            ("--dcp", "dcp"), ("--decode-context-parallel-size", "dcp"),
            ("--dp", "dp"), ("--data-parallel-size", "dp"),
        ]
        for flag, key in pairs:
            st = probe_core.parse_startup_argv([flag, "3"])
            self.assertEqual(st[key], 3, (flag, key, st))
        # 别名同键，后出现者覆盖
        st = probe_core.parse_startup_argv(["--tp=1", "--tensor-parallel-size", "4"])
        self.assertEqual(st["tp"], 4)

    def test_negative_value_consumed(self):
        st = probe_core.parse_startup_argv(["--max-model-len", "-1"])
        self.assertEqual(st["max_model_len"], -1)
        self.assertIn("--max-model-len=-1", st["args"])

    def test_bare_switch(self):
        st = probe_core.parse_startup_argv(["--arch=x", "--prefill-chunk-12k"])
        self.assertIs(st["prefill_chunk_12k"], True)
        self.assertIn("--prefill-chunk-12k", st["args"])

    def test_draft_and_model_basename(self):
        st = probe_core.parse_startup_argv(
            ["--model=/data/m/Qwen4-35B-A3B-FP8/", "--draft-model", "/models/draft/Qwen3-0.6B"])
        self.assertEqual(st["model_path_basename"], "Qwen4-35B-A3B-FP8")
        self.assertEqual(st["draft_model_basename"], "Qwen3-0.6B")

    def test_api_key_redacted(self):
        for argv in (["--arch=x", "--api-key", "sk-SECRET123"],
                     ["--arch=x", "--api-key=sk-SECRET456"]):
            st = probe_core.parse_startup_argv(argv)
            blob = json.dumps(st, ensure_ascii=False)
            self.assertNotIn("sk-SECRET", blob)
            self.assertIn("--api-key=<redacted>", st["args"])

    def test_no_hit_returns_none(self):
        self.assertIsNone(probe_core.parse_startup_argv([]))
        self.assertIsNone(probe_core.parse_startup_argv(None))
        self.assertIsNone(probe_core.parse_startup_argv(
            ["bash", "/opt/sm75-workbench/probe/deploy/rt-gpustack-entrypoint.sh"]))

    def test_gpu_mem_util_float_string(self):
        st = probe_core.parse_startup_argv(["--gpu-memory-utilization", "0.85", "--spec-method", "eagle"])
        self.assertEqual(st["gpu_memory_utilization"], "0.85")
        self.assertEqual(st["spec_method"], "eagle")


class TestStartupCollect(unittest.TestCase):
    def setUp(self):
        self._orig = probe_core.engine_argv_from_pid

    def tearDown(self):
        probe_core.engine_argv_from_pid = self._orig

    def test_proc1_preferred(self):
        probe_core.engine_argv_from_pid = lambda pid=1: TestStartupParse.REAL_ARGV[:]
        toks, src = probe_core.collect_startup_tokens(
            environ={"SM75_ENGINE_STARTUP_ARGS": "--arch=from_env"})
        self.assertEqual(src, "proc1")
        st = probe_core.parse_startup_argv(toks)
        self.assertEqual(st["arch"], "muse_glimmer")

    def test_env_fallback_when_proc1_not_engine(self):
        probe_core.engine_argv_from_pid = lambda pid=1: ["python3", "-I", "-B", "-c", "print(1)"]
        toks, src = probe_core.collect_startup_tokens(
            environ={"SM75_ENGINE_STARTUP_ARGS": "--arch=muse --max-num-seqs 8"})
        self.assertEqual(src, "env")
        st = probe_core.parse_startup_argv(toks)
        self.assertEqual(st["arch"], "muse")
        self.assertEqual(st["max_num_seqs"], 8)

    def test_none_when_both_absent(self):
        probe_core.engine_argv_from_pid = lambda pid=1: None
        toks, src = probe_core.collect_startup_tokens(environ={})
        self.assertIsNone(toks)
        self.assertIsNone(src)

    def test_frame_integration(self):
        probe_core.engine_argv_from_pid = lambda pid=1: None
        env = probe_core.env_from_os({
            "SM75_ENGINE_STARTUP_ARGS": "--arch=muse_glimmer --quant=nvfp4 --tensor-parallel-size=4",
            "SM75_PROBE_INTERVAL_S": "3",
        })
        p = probe_core.Probe(env, StubAdapter(), log=lambda *a: None)
        f = p.build_frame([], [])
        st = f["engine"]["startup"]
        self.assertIsNotNone(st)
        self.assertEqual(st["arch"], "muse_glimmer")
        self.assertEqual(st["tp"], 4)
        # 缓存：解析成功后不再重读
        f2 = p.build_frame([], [])
        self.assertIs(f2["engine"]["startup"], st)

    def test_frame_integration_null(self):
        probe_core.engine_argv_from_pid = lambda pid=1: None
        env = probe_core.env_from_os({})
        p = probe_core.Probe(env, StubAdapter(), log=lambda *a: None)
        f = p.build_frame([], [])
        self.assertIsNone(f["engine"]["startup"])


class TestProtocolCompat(unittest.TestCase):
    def test_version_not_bumped(self):
        self.assertEqual(probe_core.PROBE_VERSION, "1.1.0")

    def test_legacy_fields_kept(self):
        env = probe_core.env_from_os({"PSTATE_GPUS": "4,5,6,7"})
        p = probe_core.Probe(env, StubAdapter(), log=lambda *a: None)
        f = p.build_frame([{"index": i, "util": 0} for i in range(8)], [])
        for k in ("schema", "engine_id", "runtime", "model", "model_access", "ts", "seq",
                  "probe", "gpus", "gpu_ids", "gpus_scope", "ssd_kv", "cacheSeconds",
                  "p2p", "topology", "engine", "power", "capabilities", "command_results", "events"):
            self.assertIn(k, f)
        self.assertEqual(f["schema"], "sm75.probe.v1")


if __name__ == "__main__":
    unittest.main(verbosity=2)
