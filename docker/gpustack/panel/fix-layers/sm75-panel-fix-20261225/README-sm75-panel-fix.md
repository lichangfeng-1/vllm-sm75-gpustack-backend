# sm75-panel-fix-20261225 — r33df6 生产面板修复层（窗口SM75-PFIX）

派生镜像 `vllm-sm75-gpustack:v0.1.7-cn-r33df6-panel-v2`（`3a389cb57e97`，100.10），
基座 `vllm-sm75-gpustack:v0.1.7-cn-r33df6`（`d40a4b7b0ee2`）原 tag 不动。

## 修的两件事

- **D2**：overlay `../console/original-tests.mjs`（cb0bd3c 修复版）——GPUStack external 模式下
  speedtest 推理请求改注入绝对引擎 URL；SQL 同源相对路径保留。负控复现用户截图报错
  `missing an 'http://' or 'https://' protocol`（harness 18001 `/api/models`）。
- **P8**：r33df6 镜像缺面板 P8 链三件（宿主 `pstate-host` 只作全局降档、不消费面板命令，
  故此前「P8 可用」为宿主路径错觉）。回迁：
  - `libnvidia-api.so.1` ← 宿主 `/usr/lib/x86_64-linux-gnu/`（驱动 620.70.10，
    sha256 `8724655c…`）→ `/usr/local/nvidia/lib64/`（console `standalone.mjs:271`/`server.mjs:1403` 检查路径）
  - `pstate-supervisor.sh` ← Pure-RT panel-v2 镜像实证版（sha256 `880e2e7b…`，
    写 `/tmp/pstate-state.json`＋消费 `/tmp/pstate-command.json`＋按流量切 8↔16）→ `/opt/vllm-sm75/`
  - `nvidia-pstated` v1.0.9（GPL-3.0-only，https://github.com/sasha0552/nvidia-pstated ，
    未修改发行二进制，见 `nvidia-pstated.NOTICE`）← 同上镜像 → `/usr/local/bin/`

## 构建与验证

- `buildit-v2.sh`（100.10 执行）：组装上下文（宿主 lib＋RT 镜像 docker cp 取 pstated）＋
  `docker build -f Dockerfile.sm75-panel-fix-v1`，构建期 sha256/断言见 Dockerfile。
- `pfix-verify-v1.sh`＋`mock/`＋`mockbin/`：零卡 mock 验证（假引擎＋假 nvidia-smi/pstated），
  断言 PID1/页面 200/WS 101/同源代理/pynvml/D2 正负控/P8 链 active→idle→命令消费。
- 两二进制不入库（体积＋宿主/上游来源）；构建时由 `buildit-v2.sh` 在 100.10 现取。

## 冲突面提示（真机验证留档）

宿主 `pstate-host-v1.sh` 常驻 `nvidia-pstated -i 0-7 -psl 8 -psh 16 -ibs 1200`；容器内
supervisor 起用后两方同写 P-state。切生产前主控需二选一（停宿主 unit 或行 env 设
`SM75_PSTATE_DISABLE=1` 回退面）。
