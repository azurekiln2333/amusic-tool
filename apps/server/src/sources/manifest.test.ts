import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { mergeLimits } from './limits.js';
import { findMissingSources, resolveSourcesDir, SOURCE_MANIFEST } from './manifest.js';
import { SourceRegistry } from './registry.js';

const fixtureDirectories: string[] = [];

function makeFixtureDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'music-tool-test-sources-'));
  fixtureDirectories.push(directory);
  return directory;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const directory of fixtureDirectories.splice(0)) {
    // 只清理由本测试创建、且仍直接位于系统临时目录下的 fixture。
    expect(dirname(realpathSync(directory))).toBe(realpathSync(tmpdir()));
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('local music source assets', () => {
  it('loads synthetic scripts without depending on or executing private assets', () => {
    const sourceRoot = makeFixtureDirectory();
    for (const entry of SOURCE_MANIFEST) {
      const path = join(sourceRoot, entry.relativePath);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `/* Synthetic test fixture: ${entry.id} */`, 'utf8');
    }
    vi.stubEnv('SOURCES_DIR', sourceRoot);
    expect(findMissingSources(sourceRoot)).toEqual([]);

    const guestFactory = vi.fn(async () => { throw new Error('No source should execute during asset loading'); });
    const registry = new SourceRegistry({ limits: mergeLimits(), guestFactory });
    try {
      expect(registry.all).toHaveLength(16);
      expect(new Set(registry.all.map((record) => record.manifest.id)).size).toBe(16);
      for (const record of registry.all) {
        expect(record.manifest.relativePath).toMatch(/^[a-z0-9/-]+\.js$/);
        const bytes = readFileSync(join(sourceRoot, record.manifest.relativePath));
        expect(record.script).toBe(bytes.toString('utf8'));
        expect(record.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
        expect(record.result.errorReason).toBeUndefined();
      }
      expect(registry.get('src-exclusive-v6')?.result.state).toBe('paused');
      expect(guestFactory).not.toHaveBeenCalled();
    } finally {
      registry.close();
    }
  });

  it('locates the default private asset directory without requiring its files', () => {
    vi.stubEnv('SOURCES_DIR', '');
    const sourceRoot = fileURLToPath(new URL('../../../../music-sources/', import.meta.url));
    expect(resolveSourcesDir()).toBe(resolve(sourceRoot));
  });

  it('reports missing assets only when a caller explicitly checks the directory', () => {
    expect(findMissingSources(makeFixtureDirectory())).toEqual(SOURCE_MANIFEST);
  });

  it('keeps explicit asset directory overrides ahead of the default layout', () => {
    vi.stubEnv('SOURCES_DIR', 'custom-source-assets');
    expect(resolveSourcesDir()).toBe(resolve('custom-source-assets'));
    expect(resolveSourcesDir('explicit-source-assets')).toBe(resolve('explicit-source-assets'));
  });
});
