# 归档：旧 docs 索引（v53 及更早）

> ⚠ 本文件为旧文档索引的归档留档（v53 及更早路径）；目录已重构为 `panel/` `rt/` `sm75/` 三个自包含目录，部分链接已失效。现行入口见仓库根 README 与各目录 README。

# docs 目录索引

| 文档 | 用途 |
|---|---|
| [engines/sm75.md](../README.md) | SM75 vLLM 主线：镜像、args/env 逐项表、注意事项、性能摘要、三档终态与独立面板栈/探针接入 |
| engines/rt.md | Pure-RT 线：上游 v0.2.1、探针薄层 r6c、独立面板接入与环境变量 |
| [engines/fl.md](fl.md) | fastllm 线（已归档，仅作历史记录保留） |
| [perf-sm75.md](perf.md) | SM75 线实测性能全表：三档九档与历史对比（各表绑定测试日期与配置） |
| platform.md | 平台形态一瞥（面板截图） |
| [tp4-4card.md](tp4-4card.md) | 4×T10 TP4 兼容路径（参数块差异、env 调整、启动与注意事项） |
| panel-deploy.md | 独立面板栈与探针部署手册（前提/镜像与编排/.env/探针薄层/首启验证/接入引擎/FAQ/升级回退/参数对拍表） |
| panel-deploy-from-zero.md / .en.md | 从零开始部署教程：顶部 TL;DR 快速开始＋资产下载/校验/load/.env/起面板/接入引擎/FAQ（中/英） |
| [releases/pkg-v1.25-sm75-v0.1.7.md](../releases/pkg-v1.25-sm75-v0.1.7.md) / [.en.md](../releases/pkg-v1.25-sm75-v0.1.7.en.md) | v1.25 SM75 线发布说明（v0.1.7，中/英） |
| releases/pkg-v1.25-rt-v0.2.1.md / .en.md | v1.25 Pure-RT 线发布说明（v0.2.1，中/英） |
| [releases/pkg-v1.24-sm75.md](../releases/pkg-v1.24-sm75.md) / [.en.md](../releases/pkg-v1.24-sm75.en.md) | v1.24 SM75 线发布说明（中/英） |
| releases/pkg-v1.24-rt.md / .en.md | v1.24 Pure-RT 线发布说明（中/英） |

相关（仓内其它目录）：独立面板栈部署 · 面板部署手册 · 探针帧字段 · 面板脚本（load / prefetch） · [后端注册卡](../gpustack/backend-version-card-v1.md) · 离线件清单 · [NOTICE.md](../../NOTICE.md) · [LICENSE](../../LICENSE)。

> 语言约定：本页体系以中文为主（专有名词、参数名保留英文）；总览见仓根 [README.md](../../README.md) / [README.en.md](../../README.en.md)。
