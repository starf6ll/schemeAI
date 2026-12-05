import fs from 'node:fs';
import path from 'node:path';

const required = ['index.html', 'styles.css', 'app.js', 'vercel.json', 'api/[[...path]].js', 'lib/auth.js', 'lib/catalog.js', 'lib/redis.js', 'lib/telegram.js'];
const missing = required.filter((file) => !fs.existsSync(path.resolve(file)) || fs.statSync(path.resolve(file)).size === 0);
if (missing.length) {
  console.error(`Missing required files: ${missing.join(', ')}`);
  process.exit(1);
}
const config = JSON.parse(fs.readFileSync('vercel.json', 'utf8'));
if (!config.rewrites?.length || !config.functions?.['api/[[...path]].js']) process.exit(1);
console.log(`FreezerAI build files verified: ${required.length}`);
