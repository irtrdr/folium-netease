import type { FoliumSourceDef } from '@folia/folium';
import webPackage from 'virtual:folia-web-package';
import { createSource as createCoreSource, type NeteaseSourceEnv } from '../core';

// netease/web/index.ts
// 网页版模块（构建成 web.mjs，tools/web.mjs）：Folia 的网页版不跑模组，从部署者配置的地址 import 这个模块，
// 按“外部网页音源模块”接口（版本 1）注册它。env 和 Folia 桌面版 client 拼的一样（没有 main 入口，`call` 总是失败），
// 另外带上 `web.apiBase`：部署者给这个音源配的 API 地址（Docker 里是网关下的 /netease）。请求都发到那里，不经 main 入口。

/** 接口版本：Folia 只加载它认识的版本。 */
export const foliaWebSource = 1;

/** 模组清单（mod.json），网页版按它取名字、短 id 与能力。 */
export const manifest = webPackage.manifest;

/** 语言表，含构建生成的 zh-TW。 */
export const locales = webPackage.locales;

/** 音源定义：core 的 createSource，env 由 Folia 网页版给（带 `web`）。 */
export const createSource = (env: NeteaseSourceEnv): FoliumSourceDef => createCoreSource(env);
