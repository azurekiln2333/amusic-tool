/**
 * 生产环境启动脚本（宝塔 Node 项目可直接指向此文件）。
 *
 * 为什么需要它，而不是让用户手写 `HOST=0.0.0.0 node dist/server.js`：
 * 宝塔的「Node 项目」面板里配置环境变量比较绕（要写多行、格式易错），
 * 而漏配 `HOST` 会导致服务只监听 127.0.0.1 —— Nginx 反代直接 502，
 * 且现象（502）与原因（监听地址）之间没有明显关联，排查成本高。
 *
 * 这里把「面向反代部署」的正确默认值固化下来，让面板里零配置也能跑通：
 * - HOST 默认 0.0.0.0：让 Nginx 能转发进来
 * - TRUST_PROXY 默认 1：让限流能识别真实访客 IP，而不是把所有人算成 127.0.0.1
 *
 * 两者都仍可被显式环境变量覆盖，方便裸跑（无 Nginx）的场景。
 */

// 必须先于 config.js 求值，因此用动态 import 延迟加载业务模块
process.env.HOST = process.env.HOST?.trim() || '0.0.0.0';
if (process.env.TRUST_PROXY === undefined || process.env.TRUST_PROXY.trim() === '') {
  process.env.TRUST_PROXY = '1';
}

await import('./dist/main.js');
