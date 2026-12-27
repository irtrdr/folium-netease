# 网易云音乐（`netease`）

> [!IMPORTANT]
> 非官方第三方模组，和 Folia 官方无关 desu！免责声明见仓库根的 README：https://github.com/irtrdr/folium-netease

呜哇～前辈！这里是本喵从 Folia `57964ac29` 的 `sources/netease/` 抠出来的网易云音乐音源模组（Folium 2）desu（｀・ω・´）
在不带网易云的 Folia 上，它用 `mod.json` 的 `sources[].claims` 接管原来的 `netease` 音源，沿用原来的登录、歌单和历史，一点都不会弄丢喵！
下面的说明大半照抄 Folia 原来那份 README（原作者写得太好了，本喵只是补了网页版和 Docker 的部分），里面说的「改了什么」都是 Folia 原本就有的改动，不是本喵的功劳。

- **上游**：第三方库 `@neteasecloudmusicapienhanced/api`，它替 Folia 向网易云自己的接口（例如 `interface.music.163.com`）发请求，是可靠的伙伴 desu。
  上游仓库已归档清空（呜呜）；本喵在删库前 fork 了一份，完整历史在 https://github.com/irtrdr/api-enhanced 。
- **版本**：4.41.1。本目录的 `package.json`、仓库根的 `package.json` 和 `docker/api/package.json` 都钉这个版本；升级时几处一起改，
  连同各自的锁文件，再改 `core/neteaseRaw.ts` 的 `NETEASE_RAW_BACKEND`。漏掉一处的话 `test/core/neteaseRaw.test.ts` 会生气哦（｀Д´）
- **桌面端怎么用**：包声明成 `asar`，构建把它和它的依赖装进 `deps.<指纹>.asar`。main 入口（`main/index.ts`）在工作线程
  （`worker.cjs`，源码 `main/neteaseApiWorker.cjs`，线程由 `main/neteaseApiHost.cjs` 开）里经 `@folia/source-deps` 从归档加载包，
  起一个只听 `127.0.0.1` 的本地服务；页面直接向 `http://127.0.0.1:<端口>` 发 HTTP（`core/netease.ts`），端口由 rpc `status` 给喵。
  - main 入口一加载就起服务（和 Folia 内置网易云时应用启动时一样）；完整启用和只用于匹配时宿主一启动都加载它（匹配要后端随时能答，冷启动要几秒，
    比自动匹配每家的等待上限长）。状态每次变化经 `folium.rpc` 的 `status` 推给 client，起不来时提示一次（`core/neteaseLocalService.ts`），登录窗口能重启它。
  - 模组停下（`onBeforeUnload`）或应用退出时结束工作线程；再启用时起新的一个，满血复活！
  - 登录的 cookie 在页面存储 `online_provider:netease:cookie`（匿名的在 `anonymous_cookie`），更早的 Folia 存的 `netease_cookie`、
    `netease_anonymous_cookie` 由 Folia 读到时搬过来。
  - 诊断与自检：后端登记在 `api.diagnostics`，登录窗口的诊断报告与自检经 rpc 的 `diagnostics`、`selfCheck` 取；报告里网易云这一份由
    `core/neteaseLoginDiagnostics.ts` 排，自检在 `core/neteaseSelfCheck.ts`。
- **网页版怎么用**（本喵加的）：Folia 的网页版不加载模组，要能从部署者配置的地址 import 外部模块才行；网页版模块 `web.mjs`（`web/index.ts`，“外部网页音源模块”
  接口版本 1），用 `core/` 的 `createSource` 注册；请求发到部署者给的 `apiBase`，没给时请求报「未配置」。Docker 镜像在
  `/_folia/web.mjs` 提供这个模块 desu。
- **Folia 原来对上游改了什么**（都在 `main/`，本喵原样保留）：
  - 加载前替换包内部的 `util/request` 导出（`withoutImplicitClientIp`）：只有显式要求随机国内 IP 的请求才带伪造的来源 IP，其余请求
    不写 `X-Real-IP` / `X-Forwarded-For`。原因写在 `neteaseApiStartup.cjs`：上游默认的写法会让扫码确认失败。本仓库的 Docker 镜像用
    `docker/patch-client-ip.mjs` 对包的 `server.js` 做同样的事（也是照 Folia 的 Docker 补丁抄的）。
  - 推迟加载包依赖的 jsdom，到收藏歌单这类带 checkToken 的请求才加载（`lazyJsdom.cjs`）。
  - 启动时刷新匿名 token 和 xeapi 公钥，每个网络请求有时限（`neteaseApiStartup.cjs`），因为上游的启动请求本身没有超时。
  - 登录诊断包在请求外面（`neteaseLoginDiagnostics.cjs`）。
- **上游变了怎么跟**（紧急出动！）：
  - `main/neteaseApiWorker.cjs` 直接按路径加载包里的这几个文件：`util/request`、`main`、`util/xeapiKey`、`util/index`、`server`，
    `main/neteaseApiStartup.cjs` 还挂 `module/login_qr_check` 与 `util/option`；Docker 的补丁脚本改的是 `server.js`。升级前先看这些文件
    还在不在、导出的名字变没变喵。
  - 模组的 `platform.raw`（`raw@1`）按包里 `module/` 的文件名直通后端：哪些模块能读、能写、永远拒绝，记在 `core/neteaseRaw.ts` 的
    分类表里，表外的一律拒绝。上游新增模块、有人要用时在表里补一行；改名或删掉的模块，单测（`test/core/neteaseRaw.test.ts`）读包的
    `module/` 目录会报出来，绝不放过 desu！

- **已知情况（保持现状）**：上游包把匿名 token 和 xeapi 公钥写在系统临时目录（`os.tmpdir()`）下的 `anonymous_token`、
  `xeapi_public_key` 两个文件里（`main/neteaseApiWorker.cjs` 按这两个路径读写），不在模组数据目录里。「清除数据」不删它们：它们不是
  登录凭据（登录的 cookie 在页面存储里，会被清掉），下次启动后端时会刷新；路径是上游定的，所有用这个包的程序共用。
  「设置 → 音源」这一行的占用也不算这两个文件。

## 心动模式

桌面版播放网易云歌曲时，点进度条左侧的图标，依次切换 **顺序播放 → 随机播放 → 单曲循环 → 心动模式 → 顺序播放**。命令面板里也能搜「切换网易云播放模式」。切换时不会重播当前歌曲，暂停时切换也会保持暂停。私人 FM、其他音源和舞台播放不显示这个按钮。

登录后，心动模式根据「我喜欢的音乐」获取推荐。正在听的歌已点红心时，会优先用它作为推荐起点。用播放条切入心动，下一首开始听推荐。切回顺序时，当前歌会播完，再接着听原歌单的下一首。随机播放用 Folia 的打乱队列功能，切回顺序时会还原打乱前的顺序。

也可以在「书库 → 网易云 → 推荐」直接点「心动模式」电台，从红心歌开始。桌面版再点心动图标可接回原先被打断的歌。网页版沿用 Folia 的电台操作。

切换使用 Folium 的 `playback.control`（打乱队列、切换单曲循环）和 `playback.queue`（接入推荐、恢复原队列）。顺序和位置只在当前窗口保留，重启后失效。手动换队列会结束这次切换。Folia 一次最多可替换 5000 首，原歌曲引用过期时无法恢复。

## 能力（必杀技一览！）

扫码登录、歌曲 / 专辑 / 歌单搜索、歌曲详情（一次 50 首）、按音质取地址（会员歌曲只给试听片段时标成试听）、下架与灰色歌曲的标记和替代版本、
听歌上报（`reports@1`；云盘歌和非数字 id 不报）、逐字歌词（`yrc`，也是别的歌的歌词来源，`lyrics@1.crossSource`，在来源列表里叫
`name.lyrics`；停用后仍可只用于匹配，`keepForMatching`）、副歌区间、歌手的另一种写法、本地歌的元数据匹配（`songs@1.metadataMatch`）、
账号的歌单与收藏专辑、红心、云盘、听歌排行（最近一周、所有时间）、歌单 / 专辑 / 歌手详情、每日推荐与历史日推、日推风格、私人 FM
（模式与场景，`core/neteaseFmCatalog.ts`）、推荐歌单、探索页（`core/neteaseExplore.ts`）、歌单增删歌与收藏、封面按尺寸要（`covers@1`）、
`platform.raw`（`raw@1`）。好多好多，本喵数得眼睛都花了（@_@）

歌的 id 是网易云的数字 id 写成的文字，`folium.omni` 交给模组的和 Folia 内置网易云时一样（`String(id)`）。网易云自己的字段（`fee`、`privilege`、
`noCopyrightRcmd`、`resourceState`、`t`、歌手的另一种写法 `otherArtistNames`）在歌的 `data` 上；更早的 Folia 存下的歌把这些字段放在顶层，
宿主交给模组时折回 `data`，旧的队列与历史照旧读得回来。没有 id 的歌手、专辑（云盘歌）`ref: false`。以上 desu～（＾▽＾）ノ
