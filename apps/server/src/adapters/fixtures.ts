import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * fixture 加载助手。
 *
 * fixture 都是用**真实平台响应裁剪**而来（只保留适配器读取的字段，结构不变），
 * 完整 3.3MB 响应不入库，避免仓库膨胀。
 * 这样字段映射测试能真实覆盖平台命名（如 `songmid` 而非 `mid`），
 * 而不是拿一份自己想象的 JSON 自欺欺人。
 */
export function loadFixture<T>(name: string): T {
  const path = fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}
