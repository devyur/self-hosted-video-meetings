// Takes pictures of the main screens at PC and phone sizes (see e2e/screenshots.spec.ts).
//   npm run screenshots                  -> screenshots/
//   npm run screenshots -- before        -> screenshots/before/  (any folder name)
// Works the same in cmd, PowerShell and bash.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const sub = process.argv[2];
const env = { ...process.env, SCREENSHOTS: '1', SCREENSHOT_DIR: sub ? join('screenshots', sub) : 'screenshots' };
const result = spawnSync('npx', ['playwright', 'test', 'e2e/screenshots.spec.ts'], { stdio: 'inherit', env, shell: true });
console.log(`\nScreenshots saved in ${env.SCREENSHOT_DIR}/pc and ${env.SCREENSHOT_DIR}/phone`);
process.exit(result.status ?? 1);
