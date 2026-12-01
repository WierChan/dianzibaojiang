# Docker + GitHub Actions 部署

项目采用 Next.js `output: "export"`：构建生成 `out/`，生产镜像使用 Nginx 提供静态文件。容器内无需 Node.js，也不需要后端或数据库。

## 自动部署流程

1. 推送到 `main`，或在 GitHub Actions 的 **Docker CI/CD → Run workflow** 中选择 `main`。
2. Docker 构建阶段执行 `npm ci`、`npm run lint`、`npm run build`。
3. 在 Actions 中启动镜像，检查首页、JavaScript 资源、robots.txt、sitemap.xml、Google 验证文件和 404 状态码。
4. 将带有提交 SHA、运行编号的镜像压缩，经 SSH 传输到服务器。
5. 服务器加载镜像，用 Docker Compose 更新容器，等待健康检查通过，再切换 `current` 发布记录。失败时尝试恢复上一版，工作流仍标记为失败。

PR 会执行构建和容器检查，不读取 SSH Secrets、不部署。手动运行非 `main` 分支也只检查。同一分支的部署串行执行，不会自动中断正在更新的容器。更新单个容器时会有短暂中断。

## 1. GitHub Secrets

在仓库 **Settings → Secrets and variables → Actions → Secrets** 配置以下四项，名称与你截图一致：

| 名称 | 内容 | 示例 |
| --- | --- | --- |
| `DEPLOY_PATH` | 服务器上的项目专用绝对路径，SSH 用户需要写权限；不填 `~` | `/opt/dianzibaojiang` |
| `SSH_HOST` | 可从 GitHub Actions 连接的服务器 IP 或 SSH 主机名，不带协议、路径和端口；不要填指向 CDN 的域名 | `203.0.113.10` |
| `SSH_PRIVATE_KEY` | 完整多行 SSH 私钥，包含 BEGIN / END；对应公钥已在服务器 `authorized_keys` 中 | `-----BEGIN OPENSSH PRIVATE KEY-----` 开头的全文 |
| `SSH_USER` | SSH 登录用户 | `deploy` |

使用部署专用、无口令的私钥。工作流不会在日志里输出私钥，也不会将它放入镜像。

以下是可选 **Variables**，不需要增加必填 Secrets：

| 名称 | 默认值 | 用途 |
| --- | --- | --- |
| `SSH_PORT` | `22` | 非标准 SSH 端口 |
| `DOCKER_PLATFORM` | `linux/amd64` | ARM64 服务器填 `linux/arm64`；只填一种架构 |
| `SSH_KNOWN_HOSTS` | 空 | 经可信渠道核验的 SSH known_hosts 内容，用于固定主机公钥 |

未设置 `SSH_KNOWN_HOSTS` 时，流程会临时扫描并信任本次获取的主机公钥，会在 Actions 中提示；这无法验证首次连接的主机身份。建议通过服务器控制台核对指纹后，把对应 known_hosts 行填入该 Variable。主机名与端口必须与 `SSH_HOST` / `SSH_PORT` 匹配。

## 2. 服务器首次准备

服务器应为 Linux，安装 Docker Engine、Docker Compose 插件 **v2.20 或更高版本**，以及 Bash、tar、coreutils、util-linux（提供 `flock`）。按 [Docker 官方安装说明](https://docs.docker.com/engine/install/) 安装适合服务器发行版的版本。

以管理员身份创建项目目录，下面的用户名、目录须与你的 Secrets 一致：

```bash
sudo install -d -o deploy -g deploy -m 755 /opt/dianzibaojiang
sudo usermod -aG docker deploy
```

Docker 用户组权限等同于主机管理员权限；使用专用部署用户，并保护好私钥。重新登录 SSH 后，以 `SSH_USER` 身份确认以下命令无需交互输入密码：

```bash
docker info
docker compose version
command -v bash tar flock realpath
test -w /opt/dianzibaojiang
```

还需将私钥对应的公钥加入该用户的 `~/.ssh/authorized_keys`，允许 GitHub Actions 访问 SSH 端口。服务器无需安装 Node.js、npm 或 Git，也无需从 Docker Hub 拉取应用镜像；构建和镜像传输由 Actions 完成。

## 3. 域名 www.dianzibaojiang.com

将域名 DNS 指向服务器，开放 HTTP/HTTPS 使用的 80/443 端口。应用只绑定服务器本机 `127.0.0.1:8080`，无需向公网开放 8080。

宿主机 Nginx 的配置示例在 [`deploy/www.dianzibaojiang.com.conf`](../deploy/www.dianzibaojiang.com.conf)。已有该域名站点时，将下面内容合入现有站点的 `server` 配置，替换原来的静态站点 `location /`，避免重复创建同域名的虚拟主机：

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

已有 HTTPS 的站点保留原证书和 HTTP → HTTPS 跳转，将代理放在处理 HTTPS 的 `server` 中。宝塔等面板可以在该站点添加反向代理，目标 URL 填 `http://127.0.0.1:8080`。新的站点需要通过面板或 ACME 工具为域名配置 TLS 证书；仓库中的示例仅提供 HTTP 配置，不会自动签发证书或修改宿主机 Nginx。

检查后重载宿主机 Nginx：

```bash
sudo nginx -t
sudo systemctl reload nginx
```

这些代理设置假定 Nginx 运行在宿主机。如果 Nginx 也运行在容器里，`127.0.0.1` 指向代理容器本身，需要另行配置容器网络与上游地址。

首次部署完成后验证：

```bash
curl -I http://127.0.0.1:8080/
curl -I https://www.dianzibaojiang.com/
```

## 4. 端口、日志与回退

首次部署会在 `DEPLOY_PATH/.env` 写入以下默认配置，后续部署保留它。需要换端口时编辑此文件，再运行部署，同时同步修改 Nginx 的上游端口：

```dotenv
BIND_ADDRESS=127.0.0.1
HOST_PORT=8080
```

服务器目录结构：

```text
/opt/dianzibaojiang/
  .env                      # 持久的端口设置
  .deploy.lock              # 防止同时更新容器
  current -> releases/...   # 最近一次健康检查通过的发布
  previous -> releases/...  # 上一次成功发布
  releases/<运行编号>-<重试编号>/
    compose.yaml
    deploy.sh
    image.txt               # 该发布的唯一镜像标签
    .env                    # 该发布的端口快照
```

查看当前服务（将目录替换为实际 `DEPLOY_PATH`）：

```bash
cd /opt/dianzibaojiang/current
APP_IMAGE="$(cat image.txt)" docker compose -p dianzibaojiang --env-file .env -f compose.yaml ps
APP_IMAGE="$(cat image.txt)" docker compose -p dianzibaojiang --env-file .env -f compose.yaml logs --tail=100
```

普通更新失败会自动尝试回退。若发布后需要主动恢复以前的业务版本，推荐在 Git 中 revert 对应提交并推送 `main`，由流水线构建、检查并部署。`previous` 和历史镜像也可用于运维排查；保留当前及上一版镜像后，可按需清理更旧发布目录及其 `image.txt` 指定的镜像。流水线会删除已加载的镜像压缩包，不会执行全局 `docker system prune` 或删除其他项目的容器、卷。

Compose 项目名固定为 `dianzibaojiang`，同一 Docker 主机仅部署此项目的一个实例；不要将其他应用命名为相同的 Compose 项目。

## 本地验证 Docker

在已安装 Docker 的机器上执行：

```bash
docker build -t dianzibaojiang:local .
docker compose up -d --wait --wait-timeout 90
curl -I http://127.0.0.1:8080/
docker compose down
```

构建环境需要访问 npm、Docker Hub 和 Google Fonts，后者用于项目现有的 `next/font/google` 字体。`.env*` 不会进入 Docker 构建上下文；当前项目没有运行时业务环境变量。如果以后加入 `NEXT_PUBLIC_*`，须在构建阶段显式传入，静态站点无法在容器启动时修改已打包的值。

实现参考：[Docker Actions 镜像加载](https://docs.docker.com/build/ci/github-actions/export-docker/)、[Compose 健康检查等待](https://docs.docker.com/reference/cli/docker/compose/up/)。
