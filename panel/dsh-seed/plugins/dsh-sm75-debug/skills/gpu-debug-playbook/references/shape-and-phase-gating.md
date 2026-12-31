# 形状门与分相优化（Shape & Phase Gating）

> 适用：某个优化"开了全有效果、开了又像有害"，或怀疑它在 decode/prefill 两相里符号相反。
> 案例来源：2026-12-15 Qwen4Exp `--enable-hc-sp`（HC 序列并行）实测（8×T10 SM75、TP8）。
> 核心句：**分相优化的开关必须按"每步真实 token 数"门控，不能做成全局布尔。**

## 一、现象：一配置两形态，符号相反

同一配置（`--enable-hc-sp` 全开）在同一台机器上的两轮九档：

| 形态 | 表现 |
|---|---|
| 1c 交互（prefill 秒完、500 token 输出=纯 decode 步） | 预填 **+12~22%**，但输出 **-24%**（ITL 10.9→14.4ms） |
| 4c 批量长档（prefill 占几分钟、decode 只占末段 20s） | TTFT 全档 **-7.6~-18.3%**，Σ 长档持平 |

**为什么**：序列并行（SP）的本质是"**拿 token 数换并行度**"——把一层的激活沿 token 维切到 8 个 TP rank 各算 1/8。
- prefill：每步上千 token，切开后每卡活多、通信藏得住 ⇒ 赚。
- decode：每步 1~32 token，切开后每卡 0.1~4 token，计算本就极小（带宽题），**只剩 gather/reduce-scatter 通信税** ⇒ 亏。

**教训**：只测 1c 会把这类优化直接误杀（它真实价值在批量长档）；**分相优化必须 1c＋4c 双测再判**。反过来，纯 decode 优化也要防 4c 长档被 prefill 掩盖。

## 二、机制拆解：SP 的"数值流"长什么样

以 Qwen4Exp 为例（改动前是**全局静态**判断）：

```
入口:  embedding 后 sp_shard(hidden)           # 全链 token 轴变 1/8
每层:  sp_all_gather(block_input) → attention  # 计算前 gather 回全量
       attention 输出(out_proj reduce_results=False) = 各 rank 部分和
       sp_reduce_scatter(attn_out)             # 用 RS 替代 all-reduce（省一半通信）
       MLP 前再 gather → MLP → 出口 RS/shard
出口:  sp_all_gather(sample_hidden)[:full_num_tokens]
```

三个关键事实：
1. **SP 是闭环**：全链 token 轴必须一致（partition 或全量），开关必须**整模型同步**——每层各算各的会接口错位。
2. `reduce_results=False` 是实现 SP 的前提：attention/MLP 的 TP 输出留"部分和"，由 `reduce_scatter` 替代 `all_reduce`（数学等价、通信减半）。
3. **关闭分支要补显式 all-reduce**：运行时切到"全量流"时，部分和必须自己闭合——`tensor_model_parallel_all_reduce(attn_out)` / `(mlp_out)`，与静态 `reduce_results=True` 数学等价（等价性由 kernel 同一）。

## 三、正解：照官方样板做 per-step 形状门

vLLM 公共算子库已有现成门（**不要自发明**）：

```python
from vllm.models.common.ops.sequence_parallel import is_sequence_parallel_active
# is_sequence_parallel_active(is_enabled, num_tokens, min_tokens=0)
#   返回 is_enabled and num_tokens >= max(tp_world_size, min_tokens)
#   docstring: "Below one token per rank the shards are mostly padding,
#               so the batch stays replicated."
```

官方样板（hy_v4 / deepseek_v32 等模型都在用）：
```python
def forward(...):
    full_num_tokens = positions.shape[-1]
    use_sp = is_sequence_parallel_active(self.sp_enabled, full_num_tokens, SP_MIN_TOKENS)
    ...  # 全模型统一使用 use_sp
```

Qwen4Exp 改造（r20hc，env `VLLM_SM75_HCSP_SHAPED=1` 门控、未设=字节等价上游）：
- model.forward/layer.forward 各算一次 `hc_sp_active`（`positions.shape[-1]` 全量 token 轴始终可用，层内自算与 model 级必然一致）；
- 6 处 `if self.use_hc_sequence_parallel` → `if hc_sp_active`；SP 关闭侧两处补 `all_reduce`；
- PLE/ngram-embedding 的 SP 旋钮（`use_sequence_parallel`/`reduce_results`）跟随同一布尔同步；
- `SP_MIN_TOKENS=128`：decode（≤max_num_seqs）不切、最小 chunk（≥512）切、混合步按总 token 数切（prefill 主导，decode 少数搭车）。

**动手前核对的清单**：
- [ ] 参数有消费者：全库 grep 开关名，**模型目录 0 命中 = 静默无效**（本案例 `--dcp-q-replicate`/`--dcp-comm-backend` 对 Qwen4Exp 就是 0 消费点，省掉两轮空跑）。
- [ ] 公共库已有门/已有样板（官方样例 > 自写）。
- [ ] cudagraph：图按形态分别捕获（decode capture size 全在小 batch=关、prefill piecewise=开），捕获前布尔一致即可，replay 固化。
- [ ] 混合 batch（chunked prefill 与 decode 同步）：按"步总 token 数"判——th2048 下绝大多数步 ≥2048，decode 税只落在纯 decode 步。
- [ ] 环境门控 + **未设 env 时字节级等价上游**（回退安全的第一要求）。
- [ ] 正确性 sanity：补丁后先短请求对拍输出（数值流错会立刻输出乱码/崩），再跑测速。

## 四、检索顺序（"不要蛮干"的落地）

1. 官方 release notes：特性 PR 号（本案例 `--enable-hc-sp` = vLLM #56322）。
2. 同族模型源码：谁已实现 per-step 门（hy_v4 的 `use_ihc_sequence_parallel = is_sequence_parallel_active(...)`）。
3. 公共算子库：`vllm/models/common/ops/sequence_parallel.py` 是否已有门/RS/AG 封装。
4. 官方博客/文档的说法（Inkling Day-0 文："Sequence parallelism for prefill"——SP 的定位本来就是 prefill）。
5. 第三方 fork 只能当线索，判定"上游行为"必须用**目标版本本体源码＋release notes**。

## 五、判定表（这类优化给结论时）

| 问 | 答法 |
|---|---|
| 收益在哪个相？ | 报 1c/4c 分形态表；prefill 看 TTFT/预填列，decode 看 ITL/Σ |
| 代价是什么相？ | 同上；分相差值要落到具体档位 |
| 采用哪种形态？ | 交互=SP 关（或形状门自动关）；批量=SP 开；形状门=两者合一 |
| 没验证什么？ | 例如 MTP/投机、PP>1、MoE-SP 交叉路径（静态 MoE SP 仍是全局开关，另有其税） |
