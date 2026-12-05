import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const destination = join(root, 'apps/server/dist/sources');
mkdirSync(destination, { recursive: true });
for (const name of ['guest-host.mjs', 'guest-prelude.mjs']) {
  cpSync(join(root, 'apps/server/src/sources', name), join(destination, name));
}
