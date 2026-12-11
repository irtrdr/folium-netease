# folium-netease

> [!IMPORTANT]
> **非官方！非官方！非官方！**（重要的事情说三遍 desu）这是一个 Folia 路人用户自己折腾的第三方仓库，和 Folia / Folium 以及它们的维护者**没有任何关系**，
> 不是官方发布，也没有得到官方的认可或支持。用的时候出了问题请来本仓库提 issue，**千万不要去 Folia 仓库报**，会给人家添麻烦的（＞﹏＜）
> 详细的免责声明在文末喵。

## 事情是这样的……

本喵是 [Folia](https://github.com/chthollyphile/folia-major) 的普通用户，每天靠它听歌续命（｀・ω・´）
某天刷到消息：Folia 内置网易云用的上游库 NeteaseCloudMusicApi Enhanced（`@neteasecloudmusicapienhanced/api`）因为版权原因删库归档了，
npm 上也标了 deprecated……呜哇，本喵当场石化（；ω；）上游都没了，Folia 以后还会不会带着网易云、带多久，本喵一个路人也不知道。

与其天天担心，不如自己动手！于是本喵从 Folia 公开仓库的 **`57964ac29`**（2026-12-11 的 main）把内置网易云音源 `sources/netease/`
和构建它用的 `dev/sources/` 脚本抠了出来，**钉死在那个版本**（上游库 4.41.1），改造成一个能单独安装的 Folium 2 模组。
就算哪天 Folia 不带网易云了，装上它也能继续听喵！燃起来了！

- 代码基本是 Folia 原样：网易云音源本体一行没改逻辑，只改了路径注释和一句报错文字。所以功劳都是 Folia 原作者们的，本喵只是搬运工 desu。
- Folia 那边以后怎么改网易云，本仓库**不会自动跟进**；要不要同步、什么时候同步，看本喵心情和能力（爆肝警告）。

## 一个仓库三样宝物

全都放在 [Releases](../../releases) 里等着前辈哦～

| 产物 | 给谁 | 怎么用 |
| --- | --- | --- |
| `folium-netease-<版本>.zip` | Folia 桌面版 | 模组面板「从 zip 安装」，或者从 Awesome-Folia 直接装 |
| `web.mjs` | 自己部署 Folia 网页版的人 | 网页版的外部音源配置里填它的地址和 API 地址 |
| `ghcr.io/irtrdr/folium-netease-api` | 用 Folia Docker 栈的人 | 把 `compose.netease.yaml` 覆盖文件加进去 |

## 桌面版（变身步骤！）

1. 下载 `folium-netease-<版本>.zip`，在 Folia 的模组面板选「从 zip 安装」。包没有签名，要先在设置里打开「社区模组」（＞﹏＜）
2. Folia 的文档里写着：安装包**不带**的内置音源，可以由模组用 `mod.json` 的 `sources[].claims` 接管。本模组认领的就是 `netease`，
   启用时 Folia 会问前辈要不要让它接管，确认之后它就以原来的身份登场，原来的登录、歌单、历史和队列都能接着用 desu～

注意注意！如果前辈用的 Folia **还自带网易云**，Folia 只会用自带的，这个包装上也不会替换它（没签名的包不让覆盖内置音源，这是 Folia 的规矩喵）。
那就继续用自带的就好，本模组是给不带网易云的 Folia 准备的备胎（；´д｀）

## 网页版（自己部署）

Folia 网页版能从部署者配置的地址加载外部网页音源模块的话，就可以用 `web.mjs`（按 Folia 的「外部网页音源模块」接口版本 1 导出），
请求发到前辈给的 API 地址。API 用 NeteaseCloudMusicApi Enhanced 的服务（或者下面的 Docker 镜像）就好啦。
`web.mjs` 要从能被页面 `import()` 的地址发出来：同源，或带 CORS 头和 JavaScript 的 MIME 类型（GitHub Release 的附件不行哦，要自己托管一份 >_<）。

## Docker

镜像就是上游 API 服务（和桌面包同一个版本，关掉了把浏览器私网地址当来源 IP 的行为，这个改法也是照 Folia 抄的），
另外在 `/_folia/web.mjs` 提供网页版模块，一石二鸟 desu！和 Folia 的 `deploy/docker/compose.yaml` 一起用：

```bash
docker compose -f compose.yaml -f compose.netease.yaml up -d
```

`compose.netease.yaml` 在本仓库的 `docker/` 下，用法写在文件开头喵～

## 开发（修行之道）

```bash
npm ci
npm run build        # dist/netease/：模组目录（Folia 开发版可直接当模组目录用）
npm run pack         # dist-packs/folium-netease-<版本>.zip
npm run build:web    # dist/web/web.mjs
npm run typecheck
npm test             # vitest 跑 test/ 下的单测
```

- `netease/`：模组源码，取自 Folia `57964ac29` 的 `sources/netease/`（`client/` 桌面版入口，`main/` 主进程入口与内嵌 API 的工作线程，
  `core/` 两端共用，`web/` 是本喵加的网页版模块入口）。上游怎么接、改了什么、上游变了怎么跟，写在 `netease/README.md` 里，前辈一定要读哦！
- `tools/`：构建、打包、网页版模块。取自同一个版本 Folia 的 `dev/sources/`，砍成只构建这一个音源，产物布局和 Folia 的内置音源一样。
- `kit/`、`types/`：Folia 的音源工具函数与公开类型（`types/folium.d.ts` 是 Folia 公开类型 `mods/folium.d.ts` 的拷贝，Folia 接口升级时整份换）。
- `test/`：单测（vitest，Node 环境），网易云相关的也是从 Folia 搬来再改成不经宿主直接测。`test/core/neteaseRaw.test.ts` 会读上游包的
  `module/` 目录核对 `raw@1` 的分类表：上游一变，它就第一个跳出来大喊（｀Д´）！
- 依赖锁文件照 Folia 那个版本的锁文件对齐，所以打出来的依赖归档和 Folia 当时内置的那份逐字节相同 desu。

CI：`.github/workflows/ci.yml` 在 push 和 pull_request 时跑 `npm ci`、`npm run typecheck`、`npm test`、`npm run release`（Node 24，ubuntu）。

发布：改 `netease/mod.json` 的 `version`，推 `v<版本>` 的 tag，`.github/workflows/release.yml` 就会出 Release 和镜像，冲鸭！

## 免责声明 / Disclaimer

- 本仓库是个人维护的**非官方第三方项目**，与 Folia、Folium、folium-compound 及其维护者、贡献者**无关**，不代表他们，也没有得到他们的认可、
  审查或支持。Folia 官方不对本模组负任何责任；遇到问题请在本仓库提 issue，不要打扰 Folia 仓库。
- 本仓库与网易云音乐及网易公司**无关**。模组只是替前辈本人的账号向网易云自己的接口发请求，不提供、不存储、不分发任何音乐内容。
  请自行遵守网易云音乐的用户协议和所在地的法律法规，仅供个人学习交流，因使用本模组产生的一切后果由使用者自行承担。
- 本模组没有签名，按「社区模组」安装，所有代码都在本仓库里公开，装之前请前辈自己判断要不要信任它。
- 按 AGPL-3.0 第 15、16 条，本程序**不提供任何担保**。
- This is an **unofficial**, fan-made repository. It is not affiliated with, endorsed by, or supported by Folia, Folium or their maintainers,
  nor by NetEase Cloud Music / NetEase, Inc. Please report problems here, not to the Folia repository. Provided as is, without any warranty.

## 许可

AGPL-3.0。代码来自 Folia（AGPL-3.0，© Folia 的作者们），本仓库的改动同样按 AGPL-3.0 发布。上游 `@neteasecloudmusicapienhanced/api` 是 MIT。
以上，汇报完毕喵～（＾▽＾）ノ
