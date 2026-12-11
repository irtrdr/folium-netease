import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// vitest.config.ts
// 单测的配置：test/ 下的 *.test.ts 在 Node 环境里跑，别名和 tsconfig.json 的 paths 一致（只类型的那几个不用在运行时解析）。

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
    resolve: {
        alias: {
            '@folia/folium-source-kit': path.resolve(root, 'kit/src/index.ts'),
        },
    },
    test: {
        environment: 'node',
        include: ['test/**/*.test.ts'],
    },
});
