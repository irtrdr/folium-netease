// kit/src/index.ts
// 取自 Folia 的 packages/folium-source-kit（音源模组共用的纯函数），只留本模组用到的几个文件。
// `import { … } from '@folia/folium-source-kit'`：别名在 tsconfig.json 与 tools/bundle.mjs 里各配一处。
// 只放纯 TypeScript：不 import 包外的任何东西，不碰 DOM 以外的平台接口。

export { codeText, errorFields, errorMessage } from './errorText';
export { MAX_KEPT, createHandedOut, cursorWords, stampCursor } from './exploreReads';
export { PERSONAL_FM_MODE_INFO, personalFmModes, type PersonalFmModeId, type PersonalFmModeInfo } from './fmModes';
export { LOGIN_REQUEST_LIMIT_MS, LoginRequestTimeout, dropLoginRequestLimits, isLoginRequestTimeout, withLoginRequestLimit } from './loginRequestLimit';
