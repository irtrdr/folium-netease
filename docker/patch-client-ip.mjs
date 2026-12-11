import fs from 'node:fs';

// docker/patch-client-ip.mjs
// 上游的 server.js 默认把请求方的 IP（req.ip）当成来源 IP 发给网易云。镜像在网关后面，那个 IP 是浏览器或容器的私网
// 地址，伪装成来源反而让扫码确认这类请求失败。改成只有 FOLIA_FORWARD_CLIENT_IP=true 时才这样做；显式要求随机国内
// IP（randomCNIP）的请求照旧。桌面包在工作线程里做的是同一件事（netease/main/neteaseApiStartup.cjs）。
// 和 Folia 的 deploy/docker/scripts/patch-music-api-client-ip.mjs 里网易云那一项相同。

const file = 'node_modules/@neteasecloudmusicapienhanced/api/server.js';
const before = `          if (options.randomCNIP) {
            ip = global.cnIp
          } else {
            ip = req.ip
`;
const after = `          if (options.randomCNIP) {
            ip = global.cnIp
          } else if (process.env.FOLIA_FORWARD_CLIENT_IP === 'true') {
            ip = req.ip
`;

const source = fs.readFileSync(file, 'utf8');
const matchCount = source.split(before).length - 1;
if (matchCount !== 1) {
    throw new Error(`Expected one client IP patch target in ${file}, found ${matchCount}`);
}
fs.writeFileSync(file, source.replace(before, after));
console.log('Disabled implicit client IP forwarding for netease');
