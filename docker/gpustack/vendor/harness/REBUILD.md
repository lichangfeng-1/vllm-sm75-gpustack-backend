# harness 依赖树重建（无 Release 资产时的备选）

`dsh-node_modules-0.2.3-alpha.4-linux-x64.tar.gz` 的复现路径。产物解包后用于
`/opt/harness/node_modules`（工作台的 DSH 运行时与 pnpm）。

## 步骤

1. 起与构建同款的 node 镜像（版本钉在 `docker/gpustack/Dockerfile.gpustack` 的 `NODE_IMAGE`）：

   ```sh
   docker run --rm -v "$PWD:/w" -w /w node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 \
     sh -c 'npm ci --omit=dev --registry=https://registry.npmmirror.com'
   ```

   （在含本目录 `package.json`/`package-lock.json` 的 `harness/` 下执行；lock 内 resolved 全为
   npmmirror 源，744 条。）

2. 打包（固定属主与 mtime，`bookworm-slim` 内只有 tar/gzip）：

   ```sh
   tar --sort=name --mtime='2026-12-14 00:00:00' --owner=0 --group=0 --numeric-owner \
       -czf harness/dsh-node_modules-0.2.3-alpha.4-linux-x64.tar.gz harness/node_modules
   ```

3. 校验自洽（解包后可加载性）：

   ```sh
   docker run --rm -v "$PWD:/w:ro" --network=none node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 \
     sh -c 'mkdir -p /opt/harness && tar -xzf /w/harness/dsh-node_modules-0.2.3-alpha.4-linux-x64.tar.gz -C /opt/harness && \
            node -e "console.log(require(\"/opt/harness/node_modules/@deepseek-ai/dsh/package.json\").version)"'
   ```

   期望输出 `0.2.3-alpha.4`。

> 注：按此重建的 tar.gz 与随 Release 资产的字节可能不同（tar 元数据差异），解包后的
> node_modules 内容一致即可；构建期 Dockerfile 对 tar.gz 的 sha 复核只针对官方资产，
> 自建包请把新 sha 记入 `SHA256SUMS` 并同步 Dockerfile 内联值。
