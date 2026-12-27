# 网页版使用与部署

[打开 MusicboxMC 网页版](https://xingtuan.dpdns.org/app/) · [官网](https://xingtuan.dpdns.org/) · [Windows 桌面版](https://github.com/xingtuan416/MusicboxMC/releases/latest)

## 第一次播放

1. 打开页面，自带《红石序曲》。点击播放，拖动进度条试听。选择自己的 `.mid` 或 `.midi` 后，设置会回到推荐值。
2. 勾选需要的音轨。调整乐器、布局或半音后，旧试听自动停止，等新结果出现再下载。音域处理会列出调整与跳过数量。
3. 网页版默认开启「生成设置 → 自动接线」与主线同步推进。一个石质按钮即可同步启动所有独立主线，保留原来的分轨。需要自己供电时取消勾选。自动接线与合并方式互相独立。
4. 下载 `.litematic`，放到 Minecraft Java 版对应游戏实例的 `schematics` 文件夹。若使用扩展钢琴音色，把结果区下载的资源包 ZIP 放到 `resourcepacks` 并启用。原版乐器请关闭钢琴包。
5. 用 Litematica 加载投影，在有权限的世界里建造或粘贴出真实方块。第一次建议使用独立创造模式存档，不旋转、不镜像。投影轮廓本身不会播放。
6. 自动接线时，默认样曲为 `101 × 3 × 3` 格、371 块。按下相对原点 `(-2, 1, 0)` 的金块上的石质按钮，沿 X 正方向跟听。手动接线时为 `99 × 3 × 3` 格、368 块，在 `(-1, 1, 0)` 送电。多入口需要同一游戏刻供电。其它设置或旧版请以结果区坐标为准。

命令方块方案要启用命令方块，粘贴时保留方块实体数据。保持结构所在区块加载，按 Start / Restart 启动。详见[命令播放](command-playback.md)。基准 TPS 默认 20，修改后需要游戏支持调速和相应权限。

## 设备、文件和试听

- 手机浏览器可以制作和保存投影，之后传给运行 Java 版的设备。当前没有基岩版输出。内置浏览器下载失败时，请用新版独立浏览器打开。安卓真机兼容性待测。
- 使用支持 Web Worker、Web Audio 和 `CompressionStream('gzip')` 的现代浏览器。网页限制为 5 MiB、10 万个音符、512 条逻辑音轨。单次任务超过 60 秒会终止。解析后的音符与音轨上限无法保证低内存设备能完成大文件，长曲可先分段或改用桌面版。
- 浏览器计算 MIDI、生成投影并在本地下载。页面内置样曲、钢琴采样、资源包和对应网页源码，打开后无需联网计算。网站仍会收到普通页面访问请求。选曲和设置不持久保存，刷新后需重新导入。
- 试听使用最终投影的触发时刻和音高。原版乐器使用合成近似音色，游戏里还会受距离、区块加载和同时发声数影响。桌面版另有布线预览、问题定位和本地采样。
- 多首歌需要独立的命令播放器时要分别生成。重复下载同一结果会得到同一个播放器标识。

## 构建与自托管

使用 Node.js 26 及以上版本，在仓库根目录执行以下命令。

```sh
npm ci
npm run build:web
```

直接打开 `out/web/index.html`，或者把这一个文件放进任意静态网站目录。没有数据库、上传服务或需要常驻的 Node 进程。只发布网页目录，保留 `out/` 里的本地乐谱、投影和测试输出在本机。

`web/worker.ts` 与桌面端共用 `src/main/pipeline.ts`，按一次选曲与设置生成试听和未压缩 NBT。网页用浏览器 gzip，桌面用 Node gzip。`scripts/build-web.mjs` 生成内嵌资源的单页，另将白名单内的构建输入打包。页面底部“开源许可”可以下载对应源码包，解压后运行上面的构建命令。

`npm run verify:web` 需要 Edge 和可执行 `java` 的 JDK。可通过 `MUSICBOXMC_BROWSER` 设置 Playwright 浏览器通道，例如 `chrome`。脚本在断网环境启动最新的单页网页，检查样曲和原版音效下载、投影 Java 校验、空白乐谱的 1 档默认值、工程保存与重新打开以及 390 px 布局。截图和校验文件保存在 `out/web-check/`。

## 官网发布与回退

维护者机器已配置 SSH 别名 `myServer` 和本地 SSH agent。首次配置其它机器时，先核实主机指纹和站点路径。其它自托管环境直接复制 HTML 即可。仓库不保存密钥，网页也没有服务器管理权限。

```sh
npm run deploy:web
```

命令先执行网页验证，再上传单页。服务器用文件锁避免并发发布，核对 SHA-256，备份旧页后在同一目录替换。源站读取结果与新文件不一致时自动恢复旧页。相同文件会跳过替换。只更新 `/app/index.html`，不修改首页或重启 Nginx。首页属于另一个站点目录，发布时须保留指向 `/app/` 的链接。

发布后从[公网首页](https://xingtuan.dpdns.org/)进入“在线制作”，试听样曲并下载。首次发布时源站和公网均有复验。若控制台显示边缘服务的访问统计脚本被页面策略拦截，保持本地处理策略不变，复测选曲、试听和下载即可。若后续需要退回旧版，按发布日志选好备份，在没有发布任务运行时通过 SSH 登录服务器，执行以下操作。先核对文件名，网页用 `app-` 前缀，首页用 `home-` 前缀，不要混用。

```sh
sudo -n ls -lt /var/backups/musicboxmc-web/
# Replace APP_BACKUP with the exact app-* basename from the listing.
sudo -n install -m 644 /var/backups/musicboxmc-web/APP_BACKUP /var/www/musicboxmc-web/app/.restore.html &&
sudo -n mv -fT /var/www/musicboxmc-web/app/.restore.html /var/www/musicboxmc-web/app/index.html
curl -fsS http://127.0.0.1:13293/app/ | sha256sum
```

对照所选备份的 SHA-256，再从公网重测。备份在站点目录外，按发布频率定期检查占用空间。现有 Nginx 足以托管这个单页，暂时无需新增管理面板。
