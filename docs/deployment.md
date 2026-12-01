# Docker 构建 + SSH 静态文件发布

项目采用 Next.js `output: "export"`。GitHub Actions 在 Docker 中构建并验证网站，将生成的静态文件直接发布到 `DEPLOY_PATH`，由现有的 80 端口网站服务提供访问。服务器不需要运行新的 Docker 容器，也不会修改端口、Nginx 配置或证书。

## 自动部署流程

1. 推送到 `main`，或在 **Actions → Docker CI/CD → Run workflow** 中选择 `main`。
2. Docker 构建阶段执行 `npm ci`、`npm run lint`、`npm run build`。
3. Actions 启动测试容器，检查首页、JavaScript 资源、robots.txt、sitemap.xml、Google 验证文件和 404 状态码。
4. 从镜像提取静态文件，通过 SSH 上传并发布到 `DEPLOY_PATH` 根目录。
5. 请求 `https://www.dianzibaojiang.com/deployment-version.txt`，确认域名正在提供本次发布的版本，再检查首页。

PR 和手动运行的非 `main` 分支只检查、不发布。同一分支的部署串行执行。

## GitHub 配置

在 **Settings → Secrets and variables → Actions → Secrets** 设置以下四项：

| 名称 | 内容 | 示例 |
| --- | --- | --- |
| `DEPLOY_PATH` | 服务器现有网站的根目录，SSH 用户需要写权限；必须是绝对路径 | `/www/wwwroot/www.dianzibaojiang.com` |
| `SSH_HOST` | SSH 服务器 IP 或主机名，不带协议、路径和端口 | `203.0.113.10` |
| `SSH_PRIVATE_KEY` | 完整多行、无口令 SSH 私钥，包含 BEGIN / END；对应公钥已在服务器 `authorized_keys` 中 | `-----BEGIN OPENSSH PRIVATE KEY-----` 开头的全文 |
| `SSH_USER` | SSH 登录用户 | `deploy` |

**`DEPLOY_PATH` 应当就是网站服务读取 `index.html` 的目录。** 产物直接放入这个目录，不额外嵌套 `out/`。已有的域名、80 端口、HTTPS 和 CDN 配置继续使用。

可选 **Variables**：

| 名称 | 默认值 | 用途 |
| --- | --- | --- |
| `SSH_PORT` | `22` | SSH 登录端口，与网站的 80 端口无关 |
| `DOCKER_PLATFORM` | `linux/amd64` | CI 测试镜像架构；静态文件发布不依赖服务器架构 |
| `SSH_KNOWN_HOSTS` | 空 | 经可信渠道核验的 known_hosts 内容，用于固定 SSH 主机公钥 |

未设置 `SSH_KNOWN_HOSTS` 时会临时扫描并信任本次获取的主机公钥，会在 Actions 中提示；这无法验证首次连接的主机身份。建议通过服务器控制台核对指纹后配置该 Variable。私钥不会写入镜像或日志。

## 服务器要求

Linux 服务器具备 Bash、tar、coreutils 和 util-linux（提供 `flock`），SSH 用户可写网站目录，网站服务可读取发布的文件。无需安装 Node.js、npm、Git 或 Docker。

可用部署用户检查：

```bash
command -v bash tar flock realpath install
test -w /你的/DEPLOY_PATH
```

## 文件替换和备份

文件先上传到 `DEPLOY_PATH/.deploy/releases/<运行编号>-<重试编号>/`，解压校验后再发布。`.deploy` 权限为 `700`，普通网站进程不可读取。

- 先发布资源，再发布 HTML，最后写入 `deployment-version.txt`。
- 每个文件通过同目录临时文件替换，避免网站读到写了一半的文件。
- 覆盖前备份同名文件；发布脚本报错时尝试恢复本次已经替换的文件。
- 保留 `.well-known`、未知文件和旧哈希资源，不执行整目录删除。打开旧页面的用户仍可读取原来的 JavaScript 资源。
- 历史备份保存在每次发布目录下的 `backup/`；确认稳定后可按需清理旧发布目录。正常业务回退可通过 Git revert 后推送 `main` 重新发布。

公开验证失败会令流水线失败，但不会自动回退已上传文件，因为域名根目录、CDN 缓存和外部网络问题也可能导致验证失败。查看 Actions 中具体失败的步骤即可区分构建、SSH 发布和公网验证问题。

## 本地 Docker 验证

`compose.yaml` 仅用于本地或 CI 检查，服务器发布流程不使用它：

```bash
docker build -t dianzibaojiang:local .
docker compose up -d --wait --wait-timeout 90
curl -I http://127.0.0.1:8080/
docker compose down
```

构建环境需要访问 npm、Docker Hub 和 Google Fonts。`.env*` 不会进入 Docker 构建上下文；当前项目没有运行时业务环境变量。

参考：[Docker Actions 镜像加载](https://docs.docker.com/build/ci/github-actions/export-docker/)、[Compose 健康检查等待](https://docs.docker.com/reference/cli/docker/compose/up/)。
