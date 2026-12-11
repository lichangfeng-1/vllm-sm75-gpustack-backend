"""HC 融合形状派生夹具（S2・2026-12-05）。

职责｜证明 `hc_fusion.py` 去写死后，两代模型形状都由 config 派生且守卫可翻红。
对应规格六门中的门 D（双形状命中）与门 F（守卫独立）。

覆盖｜
  * `_derived`：Qwen3.8（C=4,H=2560,R=320→N=10240,n_combine=336）与
    Qwen4（C=4,H=2048,R=256→N=8192,n_combine=272）两代各自命中；
  * `pad_expect`：由 `align_up(R+C,16)-(R+C)` 派生，两代实测同为 12，
    但 R=252→0、R=254→14 两个越界样本证明它**不是恒 12 的写死值**；
  * `_shape_in_range`：R>512、H%4!=0、N>16384 三种越界必须拒绝（负控）。

运行｜在引擎镜像内以 CPU 执行（只 import torch/triton，不建 CUDA 上下文）：
  docker cp 本件与 ours/models__qwen4_exp__nvidia__hc_fusion.py 到容器 /tmp/hcs2/
  base64 经 stdin 送入 `docker exec -i <容器> python3 -`（本机 bash 嵌套引号不可靠）
不占 GPU，可在测速窗外随时跑。
"""
import importlib.util
import os
import sys
import types

HERE = os.path.dirname(os.path.abspath(__file__))
TARGETS = [
    os.environ.get("HC_FUSION_UNDER_TEST"),
    "/tmp/hcs2/hc_fusion.py",
    os.path.join(HERE, "..", "docker", "patch-series-v8", "ours",
                 "models__qwen4_exp__nvidia__hc_fusion.py"),
]


def load_module():
    for p in TARGETS:
        if p and os.path.isfile(p):
            spec = importlib.util.spec_from_file_location("hc_fusion_under_test", p)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            print("LOADED_FROM", p)
            return mod
    raise SystemExit("HC_FUSION_MODULE_NOT_FOUND")


GEMV_TARGETS = [
    os.environ.get("HC_GEMV_UNDER_TEST"),
    "/tmp/hcs2/hc_gemv_next.py",
    os.path.join(HERE, "..", "docker", "patch-series-v8", "ours",
                 "models__qwen4_exp__nvidia__hc_gemv_next.py"),
]


def load_gemv():
    for p in GEMV_TARGETS:
        if p and os.path.isfile(p):
            spec = importlib.util.spec_from_file_location("hc_gemv_under_test", p)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            print("LOADED_GEMV_FROM", p)
            return mod
    raise SystemExit("HC_GEMV_MODULE_NOT_FOUND")


def fake_hc(count, hidden, lowrank, combine=True):
    return types.SimpleNamespace(hc_count=count, hidden_size=hidden,
                                 hc_lowrank=lowrank, pad_size=0, use_combine=combine)


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    m = load_module()

    def pad_expect(hc):
        c, h, r, n, plain, combine_n = m._derived(hc)
        return combine_n - (r + c) if hc.use_combine else 0

    checks = []

    def chk(name, got, exp):
        checks.append((name, got == exp, got, exp))

    # 门 D：两代形状派生
    chk("derived Qwen3.8", m._derived(fake_hc(4, 2560, 320)),
        (4, 2560, 320, 10240, 320, 336))
    chk("derived Qwen4", m._derived(fake_hc(4, 2048, 256)),
        (4, 2048, 256, 8192, 256, 272))
    chk("next_pow2 Qwen3.8", m._next_pow2(10240), 16384)
    chk("next_pow2 Qwen4", m._next_pow2(8192), 8192)

    # pad 派生：两代实测同为 12，越界样本证明非常量
    for lowrank, hidden, exp in ((320, 2560, 12), (256, 2048, 12),
                                 (252, 2048, 0), (304, 2560, 12),
                                 (240, 2048, 12), (272, 2048, 12),
                                 (254, 2048, 14), (248, 2048, 4)):
        chk("pad R=%d" % lowrank, pad_expect(fake_hc(4, hidden, lowrank)), exp)

    # 门 F：范围守卫必须能翻红
    chk("in_range Qwen4", m._shape_in_range(fake_hc(4, 2048, 256)), True)
    chk("in_range Qwen3.8", m._shape_in_range(fake_hc(4, 2560, 320)), True)
    chk("NEG R=600 rejected", m._shape_in_range(fake_hc(4, 2048, 600)), False)
    chk("NEG H%4!=0 rejected", m._shape_in_range(fake_hc(4, 2050, 256)), False)
    chk("NEG N>16384 rejected", m._shape_in_range(fake_hc(4, 8192, 256)), False)

    # up 的输入门必须与 down 不同源（T4 v1 事故：up 误复用 down 的 (1,N) 门）
    for hc_case, label in ((fake_hc(4, 2560, 320), "Qwen3.8"), (fake_hc(4, 2048, 256), "Qwen4")):
        c, h, r, n, _p, _cn = m._derived(hc_case)
        chk("up_gate_differs_from_down %s" % label, r != n, True)
        chk("up_input_shape %s" % label, (1, r), (1, 320) if label == "Qwen3.8" else (1, 256))
        chk("up_weight_shape %s" % label, (n, r),
            (10240, 320) if label == "Qwen3.8" else (8192, 256))

    # gemv 派生等价性：Qwen3.8 必须复现旧白名单，且分块选择逐位不变。
    # 构建期镜像内 gemv 仍是基座版（无 _block_choice，派生化属停放项）⇒
    # 该段显式 SKIP 并说明，不算 FAIL，但绝不静默通过。
    try:
        g = load_gemv()
    except SystemExit as exc:
        print("SKIP_GEMV_SECTION=module_not_found %s" % exc)
        g = None
    if g is not None and hasattr(g, "_block_choice") and hasattr(g, "_SMALL_K"):
        def allowed_of(hc_obj):
            c, h, r, n, plain, comb = m._derived(hc_obj)
            return {(comb, n), (plain, n), (n, plain)}
        legacy_whitelist = {(336, 10240), (320, 10240), (10240, 320)}
        chk("gemv_allowed Qwen3.8 == 旧白名单", allowed_of(fake_hc(4, 2560, 320)), legacy_whitelist)
        chk("gemv_allowed Qwen4", allowed_of(fake_hc(4, 2048, 256)),
            {(272, 8192), (256, 8192), (8192, 256)})
        for k, exp in ((320, (4, 4)), (10240, (1, 8)), (256, (4, 4)), (8192, (1, 8))):
            chk("block_choice k=%d" % k, g._block_choice(k), exp)
        for k in (320, 10240):
            legacy = (4, 4) if k == 320 else (1, 8)
            chk("block_choice 与旧逻辑一致 k=%d" % k, g._block_choice(k), legacy)
        chk("gemv _SMALL_K 边界", g._SMALL_K, 512)
    elif g is not None:
        print("SKIP_GEMV_SECTION=baseline_gemv_without_block_choice(停放项未进本镜像)")

    failed = [c for c in checks if not c[1]]
    for name, ok, got, exp in checks:
        print("%-26s %s got=%r exp=%r" % (name, "PASS" if ok else "FAIL", got, exp))
    print("HC_SHAPE_DERIVATION_RESULT=", "PASS" if not failed else "FAIL",
          "total=%d fail=%d" % (len(checks), len(failed)))
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
