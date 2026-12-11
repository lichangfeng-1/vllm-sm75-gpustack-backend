"""hc_tp_make_corpus 负控/正控（TDD：先写测试看红，再实现）。

每条测试点名它能抓的生产缺陷；期望值手推字面量，不用被测代码算期望。
★分词器是合成精确计数替身（CharTokenizer），不是在役模型分词器；
真实分词器往返成立与否属门禁 G-TOK，本文件不声称已验。
"""
import hashlib
import json
import pathlib

import pytest

from tests.w0_test_utils import CharTokenizer, LossyTokenizer

_PHRASE = ("alpha bridge canyon delta ember forest granite harbor ivory jungle "
           "kernel lantern meadow nimbus orchard pebble quartz ridge summit tundra "
           "umber velvet willow xenon yonder zephyr amber basalt cinder dusk echo "
           "flint grove hollow indigo jade knoll lumen marsh north opal prism "
           "quarry raven slate thistle vortex wharf yield ")
# 上游按 4096 字符切块取第 i 块 ⇒ 种子文本须 ≥8×4096=32768 字符才有 8 个互异块。
SEED_TEXT = "".join("%d %s" % (k, _PHRASE) for k in range(200))
SHORT_SEED = _PHRASE


def test_32_rows_four_tiers_and_literal_points():
    """抓：少生成一条／档位写错／点数沿用旧 2048 口径。"""
    from tools.hc_tp_make_corpus import TARGETS, make_rows, points_of
    rows = make_rows(SEED_TEXT, CharTokenizer())
    assert len(rows) == 32
    assert TARGETS == (512, 8192, 17920, 244736)
    for tier in TARGETS:
        assert sum(1 for r in rows if r["tier"] == tier) == 8
    # 手推：8×(511+8191+17919+244735) = 8×271356 = 2170848
    assert points_of(rows) == 2170848
    assert all(r["n_tokens"] == r["tier"] for r in rows)


def test_row_sha_is_sha256_of_text_bytes():
    """抓：sha 算在 ids 或 tier 上而非文本字节（跨跑身份对拍会失效）。"""
    from tools.hc_tp_make_corpus import make_rows
    rows = make_rows(SEED_TEXT, CharTokenizer(), targets=(512,), per_tier=2)
    for r in rows:
        assert r["sha256"] == hashlib.sha256(r["text"].encode("utf-8")).hexdigest()


def test_roundtrip_mismatch_raises():
    """抓：decode→encode 往返失配却静默出件（引擎侧点数会不等于 2170848）。"""
    from tools.hc_tp_make_corpus import build
    with pytest.raises(ValueError, match="往返"):
        build(SEED_TEXT, LossyTokenizer(), 512)


def test_empty_seed_raises():
    """抓：空种子分词为空时 reps 除零或产出空语料。"""
    from tools.hc_tp_make_corpus import build
    with pytest.raises(ValueError, match="种子"):
        build("", CharTokenizer(), 512)


def test_default_seed_keeps_upstream_text_unchanged():
    """抓：种子参数化把默认基线文本也改了（基线漂移＝偷换变量）。"""
    from tools.hc_tp_make_corpus import SEED_DEFAULT, expand_seed
    assert expand_seed(SEED_TEXT, SEED_DEFAULT) == SEED_TEXT


def test_different_seed_changes_text_sha():
    """抓：--seed 形同虚设（前缀不命中备用手段无效）。"""
    from tools.hc_tp_make_corpus import expand_seed, make_rows
    a = make_rows(expand_seed(SEED_TEXT, 20261117), CharTokenizer(), targets=(512,), per_tier=8)
    b = make_rows(expand_seed(SEED_TEXT, 20261118), CharTokenizer(), targets=(512,), per_tier=8)
    assert [r["sha256"] for r in a] != [r["sha256"] for r in b]


def test_same_seed_is_reproducible():
    """抓：扩展用了不可复现随机源（种子 sha 落盘也复现不出语料）。"""
    from tools.hc_tp_make_corpus import expand_seed, make_rows
    a = make_rows(expand_seed(SEED_TEXT, 424242), CharTokenizer(), targets=(512,), per_tier=8)
    b = make_rows(expand_seed(SEED_TEXT, 424242), CharTokenizer(), targets=(512,), per_tier=8)
    assert [r["sha256"] for r in a] == [r["sha256"] for r in b]


def test_points_gate_rejects_legacy_2048():
    """抓：点数门放行旧 32×64=2048 口径。"""
    from tools.hc_tp_make_corpus import points_gate
    points_gate(2170848)
    with pytest.raises(ValueError, match="2170848"):
        points_gate(2048)


def test_write_refuses_overwrite(tmp_path):
    """抓：重跑覆盖已落盘证据件。"""
    from tools.hc_tp_make_corpus import make_rows, write_corpus
    rows = make_rows(SEED_TEXT, CharTokenizer(), targets=(512,), per_tier=2)
    out = tmp_path / "corpus.json"
    write_corpus(rows, str(out), {"seed": 20261117})
    with pytest.raises(FileExistsError):
        write_corpus(rows, str(out), {"seed": 20261117})


def test_sidecar_records_seed_sha_and_points(tmp_path):
    """抓：种子 sha 未落盘／落的是别的字节的 sha（复现链断）。"""
    from tools.hc_tp_make_corpus import expand_seed, make_rows, write_corpus
    seed_text = expand_seed(SEED_TEXT, 20261117)
    rows = make_rows(seed_text, CharTokenizer(), targets=(512,), per_tier=2)
    out = tmp_path / "corpus.json"
    side = write_corpus(rows, str(out), {"seed": 20261117, "seed_text_sha256":
                                        hashlib.sha256(seed_text.encode("utf-8")).hexdigest()})
    meta = json.loads(pathlib.Path(side).read_text(encoding="utf-8"))
    assert meta["seed"] == 20261117
    assert meta["seed_text_sha256"] == hashlib.sha256(seed_text.encode("utf-8")).hexdigest()
    assert meta["n_points"] == 2 * 511
    assert meta["n_rows"] == 2


def test_output_bytes_are_lf_only(tmp_path):
    """抓：写盘带 CR（双口径 sha 对拍会漂）。"""
    from tools.hc_tp_make_corpus import make_rows, write_corpus
    rows = make_rows(SEED_TEXT, CharTokenizer(), targets=(512,), per_tier=2)
    out = tmp_path / "corpus.json"
    side = write_corpus(rows, str(out), {"seed": 20261117})
    assert b"\r" not in pathlib.Path(out).read_bytes()
    assert b"\r" not in pathlib.Path(side).read_bytes()


def test_32_rows_are_pairwise_distinct():
    """抓：种子文本不足 8 块时同档 8 条全同（语料多样性假象・前缀缓存必命中）。"""
    from tools.hc_tp_make_corpus import make_rows
    rows = make_rows(SEED_TEXT, CharTokenizer())
    assert len({r["sha256"] for r in rows}) == 32


def test_short_seed_text_gate_red():
    """抓：种子文本短于 8×4096 却静默出件（同档条互异不成立）。"""
    from tools.hc_tp_make_corpus import seed_text_gate
    seed_text_gate(SEED_TEXT)
    with pytest.raises(ValueError, match="32768"):
        seed_text_gate(SHORT_SEED)


def test_expand_seed_never_silently_noop():
    """抓：种子块数不足时 shuffle 空转⇒--seed 形同虚设（本轮实测抓出的缺陷）。"""
    from tools.hc_tp_make_corpus import expand_seed
    with pytest.raises(ValueError, match="未能改变"):
        expand_seed("aaaaaaaaaa", 20261118)


# ── 以下为本单（G-TOK 续接・裁26§三 甲档＋§四 卡2）新增案 ──────────────────
# 合成替身只替「外部依赖＝分词器」，不实现任何被验判据；期望值手推字面量。
# 在役分词器的真实接缝是 'Ġ'(空格)＋'#'→'Ġ#'（块0），此处用「空格＋#」等价复现。
_MERGE_SPACE_HASH = 0x10FFFF   # 专用 id：代表合并后的单 token（ASCII 种子不会撞到）
_MERGE_AB = 0x10FFFE


class SeamMergeTokenizer(CharTokenizer):
    """每字符 1 token，但「空格＋#」encode 时合并为 1 token（复现在役块0 接缝）。"""

    def __call__(self, text, add_special_tokens=False):
        ids, i = [], 0
        while i < len(text):
            if text[i:i + 2] == " #":
                ids.append(_MERGE_SPACE_HASH)
                i += 2
            else:
                ids.append(ord(text[i]))
                i += 1
        return {"input_ids": ids}

    def decode(self, ids):
        return "".join(" #" if i == _MERGE_SPACE_HASH else chr(i) for i in ids)


class InternalMergeTokenizer(CharTokenizer):
    """负控：合并发生在块内（'ab'→1 token）而非接缝⇒丢块尾无法消除⇒往返门须仍判红。"""

    def __call__(self, text, add_special_tokens=False):
        ids, i = [], 0
        while i < len(text):
            if text[i:i + 2] == "ab":
                ids.append(_MERGE_AB)
                i += 2
            else:
                ids.append(ord(text[i]))
                i += 1
        return {"input_ids": ids}

    def decode(self, ids):
        return "".join("ab" if i == _MERGE_AB else chr(i) for i in ids)


SEAM_SEED = "# alpha beta "   # 13 字符：首 '#'・尾空格⇒接缝 " #" 可合并


def test_seam_merge_is_idempotentized():
    """抓：块尾＋块首可被 BPE 合并时重复拼接少 token（在役块0 的 8192→8189）。"""
    from tools.hc_tp_make_corpus import build
    tok = SeamMergeTokenizer()
    n = len(tok(SEAM_SEED)["input_ids"])
    assert n == 13                      # 手推：块内无 " #"⇒13 字符各 1 token
    text, got = build(SEAM_SEED, tok, 2 * n)
    assert got == 26
    assert len(tok(text)["input_ids"]) == 26


def test_seam_merge_exact_count_over_many_reps():
    """抓：接缝漂移随副本数累积（drift=-(reps-1)⇒在役 244736→244622）。"""
    from tools.hc_tp_make_corpus import build
    tok = SeamMergeTokenizer()
    text, got = build(SEAM_SEED, tok, 65)   # 65 = 5×13⇒修前 4 个接缝少 4 token
    assert got == 65
    assert len(tok(text)["input_ids"]) == 65


def test_non_mergeable_seam_text_unchanged():
    """抓：接缝幂等化把不该改的块也改了（在役块1–7 drift=0⇒须逐字不变）。"""
    from tools.hc_tp_make_corpus import build
    tok = SeamMergeTokenizer()
    seed = "alpha beta gamma"           # 尾 'a'＋首 'a'⇒接缝 "aa" 不可合并
    ids = tok(seed)["input_ids"]
    assert len(ids) == 16
    text, got = build(seed, tok, 32)
    assert got == 32
    assert text == tok.decode((ids * 2)[:32])   # 与朴素拼接逐字相同⇒恒等


def test_internal_merge_is_stable_and_untouched():
    """抓：把块内合并误当接缝漂移去丢 token（块内合并往返本就稳定⇒须恒等・正控）。"""
    from tools.hc_tp_make_corpus import build
    tok = InternalMergeTokenizer()
    seed = "ab cd ef "                  # 9 字符⇒'ab' 合并后 8 ids
    ids = tok(seed)["input_ids"]
    assert len(ids) == 8
    text, got = build(seed, tok, 16)
    assert got == 16
    assert len(tok(text)["input_ids"]) == 16
    assert text == tok.decode((ids * 2)[:16])


def test_seam_merge_cascades_over_trailing_spaces():
    """抓：块尾有多个空格时只丢一个仍留可合并接缝（须丢到接缝不可合并为止）。"""
    from tools.hc_tp_make_corpus import build
    tok = SeamMergeTokenizer()
    seed = "# alpha beta  "             # 14 字符・尾两空格⇒须连丢 2 个
    assert len(tok(seed)["input_ids"]) == 14
    text, got = build(seed, tok, 28)
    assert got == 28
    assert len(tok(text)["input_ids"]) == 28


def test_lossy_decode_not_treated_as_seam_merge():
    """抓：把有损 decode 误判为 BPE 合并⇒整块被吃空⇒既有往返负控失效。"""
    from tools.hc_tp_make_corpus import build
    with pytest.raises(ValueError, match="往返"):
        build(SEAM_SEED, LossyTokenizer(), 26)


def test_identity_sha_covers_chat_template(tmp_path):
    """抓：身份 sha 漏枚 chat_template.jinja⇒实取 5 件只覆盖 4 件（证据链身份缺口）。"""
    from tools.hc_tp_make_corpus import tokenizer_identity_sha
    five = ("tokenizer_config.json", "tokenizer.json", "vocab.json",
            "merges.txt", "chat_template.jinja")
    for nm in five:
        (tmp_path / nm).write_bytes(nm.encode("utf-8"))
    sha, found = tokenizer_identity_sha(str(tmp_path))
    assert set(found) == set(five)
    assert sha is not None


def test_identity_sha_excludes_absent_files(tmp_path):
    """抓：把目录里不存在的件也列进 found（身份覆盖数虚报）。"""
    from tools.hc_tp_make_corpus import tokenizer_identity_sha
    for nm in ("tokenizer_config.json", "tokenizer.json"):
        (tmp_path / nm).write_bytes(nm.encode("utf-8"))
    sha, found = tokenizer_identity_sha(str(tmp_path))
    assert set(found) == {"tokenizer_config.json", "tokenizer.json"}
    assert "special_tokens_map.json" not in found
    assert "added_tokens.json" not in found
    assert sha is not None