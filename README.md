# 电子包浆生成器（完整版）

虽然百度贴吧的电子包浆最经典，但是我感觉电子包浆这个概念其实在各种平台和电子操作下都会出现，所以我做了这一套完整的，从多个角度切入的，电子包浆生成器（完整版）。

纯浏览器端处理,图片不会离开你的设备。

![原图 → 百度贴吧满强度包浆效果对比](docs/demo.jpg)

## 运行

```bash
npm install
npm run dev
```

## Docker 自动部署

已配置 GitHub Actions：向 `main` 推送代码后，在 Docker 中执行 ESLint、生产构建和容器检查，再通过 SSH 将静态文件发布到 `DEPLOY_PATH`；PR 只执行检查。部署只需要 `DEPLOY_PATH`、`SSH_HOST`、`SSH_PRIVATE_KEY`、`SSH_USER` 四个 Repository Secrets，无需镜像仓库账号。

域名使用 `www.dianzibaojiang.com`，由服务器已有的 80 端口网站服务读取部署目录，不创建服务器容器、不调整端口。详见 [部署说明](docs/deployment.md)。

## 预设

| 预设 | 味道 |
| --- | --- |
| 互联网经典 | 泛用型网络老化:反复 JPEG、缩放损失、噪点、偏色 |
| QQ 2008 | 冷蓝调、狠压缩、过度锐化、CRT 扫描线与光晕 |
| 百度贴吧 | 经典变绿、色度崩坏、锐化光边、反复压缩 |
| 微信转发 | 压到 640px、轻糊、截图痕迹、褪色 |
| 截图套截图 | 反复截图:状态栏残影、边缘漂移、尺寸缩水 |
| 手机屏摄 | 拿手机拍屏幕:透视畸变、失焦、真摩尔纹、眩光、传感器噪点 |
| 互联网活化石 | 所有算法轮番上阵若干轮 |

## 架构

- `lib/effects/` — 每个退化效果都是独立、可组合的纯函数(`compressJPEG`、`resizeRoundTrip`、`addNoise`、`simulateCRT`、`addMoire`、`simulateScreenshot`、`pixelate`、`addWatermark`…)
- 水印(致敬 [magiconch.com/patina](https://magiconch.com/patina/)):右下角「@用户名」白字带阴影,在管线最前面盖章,跟图一起包浆
- `lib/effects/pipelines.ts` — 预设 = 效果函数的组合;新预设只需拼装现有效果
- `lib/effects/random.ts` / `seed.ts` — 种子化随机:留空每次微妙不同,填种子则完全可复现
- 强度滑杆 0–100 平滑插值所有参数;预览在 ≤1600px 下运行以保证速度,下载时以原分辨率(≤6000px)重跑同一种子

技术栈:Next.js + TypeScript + TailwindCSS + shadcn/ui + Canvas,无后端。

## 图标

网站图标是自己包浆出来的：把原来的白字「包」图标交给本站的「百度贴吧」预设，强度 100，结果再喂回去，一共转了 3 轮。绿色、色块和白边都是算法跑出来的，没有手画。做旧时图片被挪动露出的白边裁掉了，「包」字重新居中。源文件是 `app/icon.png`（190 像素的结果放大 2 倍）和 `app/apple-icon.png`。
