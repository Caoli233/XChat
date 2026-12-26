// 把 web/ 下的页面内联进 Worker，生成可直接粘贴到 Cloudflare 后台的单文件版本
import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const webFiles = ['index.html', 'app.js', 'styles.css', 'icon.svg'];

const assets = {};
for (const file of webFiles) {
  const buffer = readFileSync(join(root, 'web', file));
  assets[file] = buffer.toString('base64');
}

const source = readFileSync(join(here, 'src/worker.js'), 'utf8');
const output = source.replace('/*__ASSETS__*/ {}', JSON.stringify(assets, null, 0));

mkdirSync(join(here, 'dist'), { recursive: true });
const target = join(here, 'dist/worker.js');
writeFileSync(target, output);

const kb = (statSync(target).size / 1024).toFixed(1);
console.log(`已生成 ${target}（${kb} KB）`);
console.log('内联资源：' + webFiles.join(', '));
console.log('下一步：npx wrangler dev 或部署后把代码粘贴到 Cloudflare 后台');
