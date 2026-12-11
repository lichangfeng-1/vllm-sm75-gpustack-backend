"""hc_tp_set_row_env.sh 测试（切 env 唯一载体・AB1 其余脚本派生单・新增件）。

判据源：上游 14-实现计划-P1-HC切分-20261117-v4.md:3997（CLI 形制・rc≠0 即 raise）／
  :4032（**从当轮恢复点整档派生・只改声明的一处・逐字节回读断言**）／:4033（T12 前补齐＋单独审查）；
  plan v7 §2.1（:233-234・只切 env 不换镜像・A/B 同用 T7 新镜像）。
★负控不测副本：从 .sh 提取**真实内嵌 python 核**（PYCORE heredoc）exec 后直调其断言函数，
  注入篡改证判别力（每门正控＋≥2 负控）。
"""
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys

import pytest

from tests.row48_test_utils import TAG_ORIGINAL, build_restore_point

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / "tools" / "hc_tp_set_row_env.sh"
KEY = "VLLM_SM75_HC_TP"
BASH = "bash"


def core_namespace():
    """提取 .sh 内真实 python 核并 exec（不跑 main）⇒ 测的是生产代码本身。"""
    src = SCRIPT.read_text(encoding="utf-8")
    m = re.search(r"<<'PYCORE'\n(.*?)\nPYCORE\n", src, re.S)
    assert m, "找不到 PYCORE heredoc ⇒ 载体形制被改坏"
    ns = {"__name__": "pycore_under_test"}
    exec(compile(m.group(1), str(SCRIPT) + ":PYCORE", "exec"), ns)
    return ns


@pytest.fixture
def rp(tmp_path):
    return build_restore_point(tmp_path / "rp")


def run_sh(rp, tag=TAG_ORIGINAL, key=KEY, value="1", apply="0", out=None,
           extra_env=None):
    out = out or (rp.parent / "out")
    env = dict(os.environ)
    env.update({
        "HC_TP_RESTORE_POINT": str(rp),
        "HC_TP_OUT": str(out),
        "HC_TP_PYTHON": sys.executable,
        "HC_TP_APPLY": apply,
        "PYTHONIOENCODING": "utf-8",
    })
    if extra_env:
        env.update(extra_env)
    r = subprocess.run([BASH, str(SCRIPT), tag, key, value],
                       capture_output=True, text=True, encoding="utf-8", errors="replace",
                       env=env, timeout=120,
                       stdin=subprocess.DEVNULL)
    return r, pathlib.Path(out)


def base_env(rp):
    return json.loads((rp / "row48-整档.json").read_text(encoding="utf-8"))["env"]


# ── 内嵌核：只改声明一处＋逐字节回读断言（正控＋≥2 负控） ──

def test_core_canonical_is_deterministic_bytes():
    ns = core_namespace()
    e = {"b": "2", "a": "1"}
    assert ns["canonical"](e) == ns["canonical"]({"a": "1", "b": "2"})
    assert isinstance(ns["canonical"](e), bytes)


def test_core_derive_changes_only_declared_key(rp):
    ns = core_namespace()
    old = base_env(rp)
    new = ns["derive"](old, KEY, "1")
    assert new[KEY] == "1"
    assert ns["assert_single_declaration"](old, new, KEY) == 1
    for k in old:
        if k != KEY:
            assert new[k] == old[k]


def test_core_derive_is_idempotent_noop_when_already_target(rp):
    ns = core_namespace()
    old = dict(base_env(rp))
    old[KEY] = "1"
    new = ns["derive"](old, KEY, "1")
    assert ns["assert_single_declaration"](old, new, KEY) == 0


def test_core_rejects_two_changed_declarations(rp):
    ns = core_namespace()
    old = base_env(rp)
    new = ns["derive"](old, KEY, "1")
    other = sorted(k for k in old if k != KEY)[0]
    new[other] = "TAMPERED"
    with pytest.raises(ns["SetRowEnvError"]):
        ns["assert_single_declaration"](old, new, KEY)


def test_core_rejects_undeclared_key_added(rp):
    ns = core_namespace()
    old = base_env(rp)
    new = ns["derive"](old, KEY, "1")
    new["SM75_INJECTED"] = "x"
    with pytest.raises(ns["SetRowEnvError"]):
        ns["assert_single_declaration"](old, new, KEY)


def test_core_rejects_undeclared_key_removed(rp):
    ns = core_namespace()
    old = base_env(rp)
    new = ns["derive"](old, KEY, "1")
    del new[sorted(k for k in old if k != KEY)[0]]
    with pytest.raises(ns["SetRowEnvError"]):
        ns["assert_single_declaration"](old, new, KEY)


def test_core_rejects_changed_key_other_than_declared(rp):
    ns = core_namespace()
    old = base_env(rp)
    new = dict(old)
    other = sorted(k for k in old if k != KEY)[0]
    new[other] = "TAMPERED"
    with pytest.raises(ns["SetRowEnvError"]):
        ns["assert_single_declaration"](old, new, KEY)


def test_core_rejects_non_string_value(rp):
    ns = core_namespace()
    old = base_env(rp)
    new = ns["derive"](old, KEY, "1")
    new[KEY] = 1
    with pytest.raises(ns["SetRowEnvError"]):
        ns["assert_single_declaration"](old, new, KEY)


def test_core_readback_assertion_catches_tampered_bytes(tmp_path, rp):
    ns = core_namespace()
    payload = {"env": ns["derive"](base_env(rp), KEY, "1")}
    p = tmp_path / "payload.json"
    raw = ns["canonical"](payload)
    p.write_bytes(raw)
    assert ns["assert_readback"](p, raw) is True
    p.write_bytes(raw + b" ")
    with pytest.raises(ns["SetRowEnvError"]):
        ns["assert_readback"](p, raw)


def test_core_readback_assertion_catches_truncated_file(tmp_path, rp):
    ns = core_namespace()
    raw = ns["canonical"]({"env": base_env(rp)})
    p = tmp_path / "payload.json"
    p.write_bytes(raw[:-1])
    with pytest.raises(ns["SetRowEnvError"]):
        ns["assert_readback"](p, raw)


def test_core_readback_missing_file_raises(tmp_path):
    ns = core_namespace()
    with pytest.raises(ns["SetRowEnvError"]):
        ns["assert_readback"](tmp_path / "absent.json", b"{}")


# ── CLI 端到端（bash 实跑・HC_TP_APPLY=0 纯本地派生） ──

def test_cli_derive_green_writes_payload(rp):
    r, out = run_sh(rp)
    assert r.returncode == 0, r.stderr + r.stdout
    assert "DERIVE_OK" in r.stdout
    p = out / "set-env-payload.json"
    assert p.exists()
    payload = json.loads(p.read_text(encoding="utf-8"))
    assert payload["env"][KEY] == "1"
    old = base_env(rp)
    for k in old:
        if k != KEY:
            assert payload["env"][k] == old[k]


def test_cli_payload_sha_matches_readback(rp):
    r, out = run_sh(rp)
    assert r.returncode == 0, r.stderr
    m = re.search(r"payload_sha256=([0-9a-f]{64})", r.stdout)
    assert m, r.stdout
    actual = hashlib.sha256(
        (out / "set-env-payload.json").read_bytes()).hexdigest()
    assert actual == m.group(1)


def test_cli_switch_to_zero(rp):
    r, out = run_sh(rp, value="0")
    assert r.returncode == 0, r.stderr
    payload = json.loads((out / "set-env-payload.json").read_text(encoding="utf-8"))
    assert payload["env"][KEY] == "0"


def test_cli_never_prints_env_values(rp):
    r, _ = run_sh(rp)
    assert r.returncode == 0
    old = base_env(rp)
    for k, v in old.items():
        if k != KEY:
            assert v not in r.stdout, "凭据值/环境值零转录被破：%s" % k
            assert v not in r.stderr


def test_cli_rejects_wrong_key(rp):
    r, _ = run_sh(rp, key="VLLM_SM75_OPT")
    assert r.returncode != 0
    assert "VLLM_SM75_HC_TP" in (r.stdout + r.stderr)


def test_cli_rejects_bad_value(rp):
    r, _ = run_sh(rp, value="2")
    assert r.returncode != 0


def test_cli_rejects_tag_mismatch(rp):
    # plan v7 §2.1：只切 env 不换镜像⇒tag 须等于封存 tag
    r, _ = run_sh(rp, tag="vllm-sm75-gpustack:some-other-tag")
    assert r.returncode != 0
    assert "tag" in (r.stdout + r.stderr).lower()


def test_cli_rejects_missing_restore_point_env(rp):
    env = dict(os.environ)
    env.update({"HC_TP_OUT": str(rp.parent / "out"), "HC_TP_PYTHON": sys.executable,
                "HC_TP_APPLY": "0"})
    env.pop("HC_TP_RESTORE_POINT", None)
    r = subprocess.run([BASH, str(SCRIPT), TAG_ORIGINAL, KEY, "1"],
                       capture_output=True, text=True, encoding="utf-8", errors="replace",
                       env=env, timeout=120)
    assert r.returncode != 0


def test_cli_rejects_missing_sealed_row(tmp_path):
    rp = build_restore_point(tmp_path / "rp", omit=["row48-整档.json"])
    r, _ = run_sh(rp)
    assert r.returncode != 0


def test_cli_rejects_wrong_argc(rp):
    env = dict(os.environ)
    env.update({"HC_TP_RESTORE_POINT": str(rp), "HC_TP_OUT": str(rp.parent / "o"),
                "HC_TP_PYTHON": sys.executable, "HC_TP_APPLY": "0"})
    r = subprocess.run([BASH, str(SCRIPT), TAG_ORIGINAL, KEY],
                       capture_output=True, text=True, encoding="utf-8", errors="replace",
                       env=env, timeout=120)
    assert r.returncode != 0


def test_cli_refuses_to_overwrite_existing_payload(rp):
    # 证据件永不改写（sm75-core）⇒已有 payload 不得静默覆盖
    r, out = run_sh(rp)
    assert r.returncode == 0
    r2, _ = run_sh(rp, out=out)
    assert r2.returncode != 0
    assert "改写" in (r2.stdout + r2.stderr) or "exists" in (r2.stdout + r2.stderr).lower()


def test_cli_payload_excludes_not_settable(rp):
    r, out = run_sh(rp)
    assert r.returncode == 0
    payload = json.loads((out / "set-env-payload.json").read_text(encoding="utf-8"))
    for k in ("id", "state", "ready_replicas", "created_at", "updated_at"):
        assert k not in payload


def test_cli_payload_keeps_replicas_untouched(rp):
    r, out = run_sh(rp)
    assert r.returncode == 0
    payload = json.loads((out / "set-env-payload.json").read_text(encoding="utf-8"))
    base = json.loads((rp / "row48-整档.json").read_text(encoding="utf-8"))
    assert payload["replicas"] == base["replicas"]


# ── apply 通道接缝（假 docker・不连服务器・真机 NOT-VERIFIABLE） ──

def make_fake_docker(tmp_path, rc=0):
    bindir = tmp_path / "bin"
    bindir.mkdir(exist_ok=True)
    rec = tmp_path / "docker-record.jsonl"
    script = bindir / "docker"
    script.write_text(
        "#!/bin/bash\n"
        "printf '%s\\n' \"$*\" >> " + str(rec).replace("\\", "/") + "\n"
        "cat >> " + str(rec).replace("\\", "/") + ".stdin\n"
        "echo 'token gpustack_AK123_SK456 leaked'\n"
        "exit %d\n" % rc, encoding="utf-8", newline="\n")
    script.chmod(0o755)
    return bindir, rec


def test_cli_apply_invokes_docker_exec_with_payload_on_stdin(rp, tmp_path):
    bindir, rec = make_fake_docker(tmp_path)
    r, out = run_sh(rp, apply="1",
                    extra_env={"PATH": str(bindir) + os.pathsep + os.environ["PATH"]})
    assert r.returncode == 0, r.stderr + r.stdout
    assert rec.exists(), "未调 docker ⇒ apply 通道未走"
    argv_text = rec.read_text(encoding="utf-8")
    assert "exec -i" in argv_text
    assert "sm75-gpustack-server-v231" in argv_text
    stdin_text = pathlib.Path(str(rec) + ".stdin").read_text(encoding="utf-8")
    payload = json.loads(stdin_text)
    assert payload["env"][KEY] == "1"


def test_cli_apply_propagates_nonzero_rc(rp, tmp_path):
    bindir, _ = make_fake_docker(tmp_path, rc=5)
    r, _ = run_sh(rp, apply="1",
                  extra_env={"PATH": str(bindir) + os.pathsep + os.environ["PATH"]})
    assert r.returncode != 0


def test_cli_apply_redacts_token_in_output(rp, tmp_path):
    bindir, _ = make_fake_docker(tmp_path)
    r, _ = run_sh(rp, apply="1",
                  extra_env={"PATH": str(bindir) + os.pathsep + os.environ["PATH"]})
    assert "gpustack_AK123_SK456" not in r.stdout
    assert "gpustack_<REDACTED>" in r.stdout


def test_cli_dry_run_does_not_invoke_docker(rp, tmp_path):
    bindir, rec = make_fake_docker(tmp_path)
    r, _ = run_sh(rp, apply="0",
                  extra_env={"PATH": str(bindir) + os.pathsep + os.environ["PATH"]})
    assert r.returncode == 0
    assert not rec.exists()


def test_cli_refuses_diagnostic_env_key_and_names_carrier(rp):
    # P0-6：诊断 env 不由本载体承载（只改声明的一处）⇒拒绝并具名正确载体
    r, _ = run_sh(rp, key="VLLM_ALLOW_INSECURE_SERIALIZATION")
    assert r.returncode != 0
    txt = r.stdout + r.stderr
    assert "起臂" in txt
    assert "W2fg" in txt