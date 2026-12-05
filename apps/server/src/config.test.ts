import { afterEach, describe, expect, it } from 'vitest';

import { DEFAULT_PORT, DEFAULT_CACHE_TTL_MS, loadConfig } from './config.js';

/**
 * 配置解析测试。
 *
 * 重点验证 prd.md「部署与合规约束」里的硬性要求：
 * 1. 默认只监听 127.0.0.1（不允许零配置就暴露公网）
 * 2. 缓存 TTL 默认 2 小时
 * 3. TRUST_PROXY 默认关闭（否则客户端可伪造 XFF 绕过限流）
 * 4. 非法环境变量回退默认值而非产生 NaN / undefined
 */

/** 环境变量相关的用例会修改 process.env，统一在用例后还原 */
const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

/** 清掉所有本模块关心的环境变量 */
function clearRelatedEnv(): void {
  for (const key of [
    'PORT',
    'HOST',
    'CACHE_TTL_MS',
    'CACHE_MAX_ENTRIES',
    'RATE_LIMIT_ENABLED',
    'RATE_LIMIT_MAX',
    'RATE_LIMIT_WINDOW_MS',
    'TRUST_PROXY',
    'MUSIC_ENABLED',
    'SOURCES_DIR',
  ]) {
    delete process.env[key];
  }
}

describe('loadConfig 默认值', () => {
  it('零配置时监听 127.0.0.1（不对外暴露）', () => {
    clearRelatedEnv();
    expect(loadConfig().host).toBe('127.0.0.1');
  });

  it('零配置时使用默认端口与 2 小时缓存 TTL', () => {
    clearRelatedEnv();
    const config = loadConfig();
    expect(config.port).toBe(DEFAULT_PORT);
    expect(config.cacheTtlMs).toBe(DEFAULT_CACHE_TTL_MS);
    expect(config.cacheTtlMs).toBe(2 * 60 * 60 * 1000);
  });

  it('零配置时启用限流且默认关闭 trustProxy', () => {
    clearRelatedEnv();
    const config = loadConfig();
    expect(config.rateLimitEnabled).toBe(true);
    expect(config.trustProxy).toBe(false);
  });

  it('默认启用歌曲下载，并由服务定位音源目录', () => {
    clearRelatedEnv();
    expect(loadConfig().musicEnabled).toBe(true);
    expect(loadConfig().musicSourcesDir).toBeUndefined();
  });
});

describe('loadConfig 环境变量覆盖', () => {
  it('HOST 可覆盖为 0.0.0.0 以对外提供服务', () => {
    clearRelatedEnv();
    process.env.HOST = '0.0.0.0';
    expect(loadConfig().host).toBe('0.0.0.0');
  });

  it('HOST 为空白字符串时视为未设置，回退 127.0.0.1', () => {
    clearRelatedEnv();
    process.env.HOST = '   ';
    expect(loadConfig().host).toBe('127.0.0.1');
  });

  it('PORT / CACHE_TTL_MS 可被覆盖', () => {
    clearRelatedEnv();
    process.env.PORT = '9000';
    process.env.CACHE_TTL_MS = '60000';
    const config = loadConfig();
    expect(config.port).toBe(9000);
    expect(config.cacheTtlMs).toBe(60_000);
  });

  it('RATE_LIMIT_ENABLED 支持多种真值写法', () => {
    clearRelatedEnv();
    for (const value of ['1', 'true', 'TRUE', 'yes', 'on']) {
      process.env.RATE_LIMIT_ENABLED = value;
      expect(loadConfig().rateLimitEnabled).toBe(true);
    }
  });

  it('RATE_LIMIT_ENABLED=0 时关闭限流', () => {
    clearRelatedEnv();
    process.env.RATE_LIMIT_ENABLED = '0';
    expect(loadConfig().rateLimitEnabled).toBe(false);
  });

  it('TRUST_PROXY=1 时开启代理信任（部署在 Nginx 后需要）', () => {
    clearRelatedEnv();
    process.env.TRUST_PROXY = '1';
    expect(loadConfig().trustProxy).toBe(true);
  });

  it('可单独关闭音频能力，并传入去除空白后的音源目录', () => {
    clearRelatedEnv();
    process.env.MUSIC_ENABLED = '0';
    process.env.SOURCES_DIR = '  D:/music/sources  ';
    const config = loadConfig();
    expect(config.musicEnabled).toBe(false);
    expect(config.musicSourcesDir).toBe('D:/music/sources');
    expect(config.rateLimitEnabled).toBe(true);
  });

  it('空白音源目录回退自动定位', () => {
    clearRelatedEnv();
    process.env.SOURCES_DIR = '   ';
    expect(loadConfig().musicSourcesDir).toBeUndefined();
  });
});

describe('loadConfig 非法输入回退', () => {
  it('PORT 非数字时回退默认端口', () => {
    clearRelatedEnv();
    process.env.PORT = 'not-a-number';
    expect(loadConfig().port).toBe(DEFAULT_PORT);
  });

  it('PORT 为 0 或负数时回退默认端口（不产生非法监听）', () => {
    clearRelatedEnv();
    process.env.PORT = '0';
    expect(loadConfig().port).toBe(DEFAULT_PORT);
    process.env.PORT = '-1';
    expect(loadConfig().port).toBe(DEFAULT_PORT);
  });

  it('CACHE_TTL_MS 非法时回退默认值', () => {
    clearRelatedEnv();
    process.env.CACHE_TTL_MS = 'abc';
    expect(loadConfig().cacheTtlMs).toBe(DEFAULT_CACHE_TTL_MS);
  });
});
