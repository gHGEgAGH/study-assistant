#!/usr/bin/env node
/**
 * 自动刷新 README.md / PROJECT_MEMORY.md 里
 *   <!-- AUTO:<ID>:START -->  ...  <!-- AUTO:<ID>:END -->
 * 之间的内容（只改标记内，标记外的手写内容一律不碰）。
 *
 * 数据全部从仓库真实文件/提交历史里算出来，所以不管是谁改的代码
 * （Google AI Studio、Gemini、agy、AstrBot、人手改）只要 push 到 main 就会自动同步。
 *
 * 触发方式：
 *   1) GitHub Actions：.github/workflows/sync-docs.yml（main 每次收到 push 后自动跑）
 *   2) 本地 pre-commit hook：.githooks/pre-commit（本地 commit 时顺手跑一次）
 *   3) 手动：node scripts/sync_project_docs.mjs   （或 npm run docs:sync）
 *
 * 只用 Node 内置模块，不需要 npm install。Node >= 18。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'dev-dist', 'build', '.gradle', 'native-shell', 'public']);
const CODE_EXT = new Set(['.ts', '.tsx', '.css', '.mjs', '.js']);
const TEST_RE = /\.test\.(?:ts|tsx|mjs|js)$/;

/* ---------------- 基础工具 ---------------- */

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(path.join(dir, entry.name), out);
    } else if (entry.isFile()) {
      out.push(path.join(dir, entry.name).replace(/\\/g, '/'));
    }
  }
  return out;
}

function read(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function countLines(file) {
  const txt = read(file);
  if (!txt) return 0;
  return txt.split(/\r?\n/).length;
}

function git(args) {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

/* ---------------- 采集数据 ---------------- */

// HEAD
let headSha = '';
let headDate = '';
let headSubject = '';
const headLine = git(['log', '-1', '--pretty=%h|%ad|%s', '--date=short']);
if (headLine) {
  const i1 = headLine.indexOf('|');
  const i2 = headLine.indexOf('|', i1 + 1);
  headSha = headLine.slice(0, i1);
  headDate = headLine.slice(i1 + 1, i2);
  headSubject = headLine.slice(i2 + 1);
} else {
  headSha = (process.env.GITHUB_SHA || '').slice(0, 7) || 'unknown';
  headDate = new Date().toISOString().slice(0, 10);
  headSubject = '(无 git 历史)';
}

// 最近提交
const recent = git(['log', '-7', '--pretty=%h|%ad|%s', '--date=short'])
  .split('\n')
  .map((l) => l.trim())
  .filter(Boolean)
  .map((l) => {
    const [sha, date, ...rest] = l.split('|');
    return { sha, date, subject: rest.join('|') };
  });

// 代码规模（业务代码，不含测试）
const codeFiles = [
  ...walk('src').filter((f) => CODE_EXT.has(path.extname(f)) && !TEST_RE.test(f)),
  ...walk('server').filter((f) => CODE_EXT.has(path.extname(f)) && !TEST_RE.test(f)),
  ...(fs.existsSync('server.ts') ? ['server.ts'] : []),
];
const codeLines = codeFiles.reduce((n, f) => n + countLines(f), 0);

// 单元测试
const testFiles = [...walk('src'), ...walk('server')]
  .filter((f) => TEST_RE.test(f))
  .sort();
const testDetail = testFiles.map((f) => {
  const txt = read(f);
  const n = (txt.match(/\b(?:test|it)(?:\.(?:skip|todo|only))?\s*\(/g) || []).length;
  return { file: f, cases: n };
});
const testCases = testDetail.reduce((n, t) => n + t.cases, 0);

// 后端路由
const routeSrcFiles = [...walk('server').filter((f) => /\.(?:ts|mjs|js)$/.test(f) && !TEST_RE.test(f)), ...(fs.existsSync('server.ts') ? ['server.ts'] : [])];
const routeRe = /(?:^|[^A-Za-z0-9_])(?:app|router)\.(?:get|post|put|patch|delete|all)\(\s*['"`]([^'"`]+)['"`]/gm;
const routes = [];
for (const f of routeSrcFiles) {
  const txt = read(f);
  let m;
  while ((m = routeRe.exec(txt))) {
    if (!routes.includes(m[1])) routes.push(m[1]);
  }
  routeRe.lastIndex = 0;
}

// 前端组件
const components = fs.existsSync('src/components')
  ? fs.readdirSync('src/components').filter((f) => f.endsWith('.tsx')).sort()
  : [];

// 数据库迁移
const migrations = fs.existsSync('supabase_migrations')
  ? fs.readdirSync('supabase_migrations').filter((f) => f.endsWith('.sql')).sort()
  : [];

// 关键依赖
let pkg = {};
try {
  pkg = JSON.parse(read('package.json') || '{}');
} catch {
  pkg = {};
}
const depAll = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
const KEY_DEPS = [
  ['react', pkg.dependencies?.react],
  ['vite', pkg.devDependencies?.vite || pkg.dependencies?.vite],
  ['express', pkg.dependencies?.express],
  ['typescript', pkg.devDependencies?.typescript || pkg.dependencies?.typescript],
  ['@supabase/supabase-js', pkg.dependencies?.['@supabase/supabase-js']],
  ['mermaid', pkg.dependencies?.mermaid],
  ['@google/genai', pkg.dependencies?.['@google/genai']],
  ['katex', pkg.dependencies?.katex],
].filter(([, v]) => v);
void depAll;

/* ---------------- 生成区块内容 ---------------- */

const fmt = (n) => n.toLocaleString('en-US');
const testCmd = testFiles.length ? `npx tsx --test ${testFiles.join(' ')}` : 'npx tsx --test server/*.test.ts';

function readmeBlock() {
  const lines = [];
  lines.push(`- **最新提交**：\`${headSha}\` · ${headDate} · ${headSubject}`);
  lines.push(`- **代码规模**：\`src/\` + \`server/\` 业务代码 ${fmt(codeFiles.length)} 个文件 / ${fmt(codeLines)} 行；单测 ${testFiles.length} 个文件 / ${testCases} 个 \`test()\` 块`);
  lines.push(`- **后端路由**：${routes.length} 条（\`server.ts\` + \`server/*.ts\`）`);
  lines.push(`- **前端组件**：${components.length} 个（\`src/components/*.tsx\`）`);
  lines.push(`- **数据迁移**：\`supabase_migrations/\` 共 ${migrations.length} 个文件`);
  lines.push(`- **关键依赖**：${KEY_DEPS.map(([k, v]) => `${k} ${v}`).join(' · ')}`);
  if (recent.length) {
    lines.push('- **最近提交**：');
    for (const c of recent.slice(0, 6)) lines.push(`  - \`${c.sha}\` ${c.date} ${c.subject}`);
  }
  lines.push('');
  lines.push('> 本区块由 `scripts/sync_project_docs.mjs` 自动生成（GitHub Actions 每次 push 后自动跑），请勿手改。');
  return lines.join('\n');
}

function readmeTestsBlock() {
  const lines = [];
  lines.push(`- **当前单测**：${testFiles.length} 个文件 / ${testCases} 个 \`test()\` 块`);
  for (const t of testDetail) lines.push(`  - \`${t.file}\`：${t.cases} 个`);
  lines.push(`- **一键命令**：\`${testCmd}\``);
  return lines.join('\n');
}

function projectMemoryBlock() {
  const lines = [];
  lines.push(`- **当前 HEAD**：\`${headSha}\`（${headDate}）${headSubject}`);
  lines.push(`- **代码规模**：${fmt(codeFiles.length)} 个文件 / ${fmt(codeLines)} 行（\`src/\`+\`server/\`，不含测试）；单测 ${testFiles.length} 个文件 / ${testCases} 个 \`test()\` 块`);
  lines.push(`- **后端路由**：${routes.length} 条；**前端组件**：${components.length} 个`);
  lines.push(`- **迁移文件**：${migrations.length ? migrations.map((m) => `\`${m}\``).join('、') : '（无）'}`);
  lines.push(`- **单测命令**：\`${testCmd}\``);
  if (recent.length) {
    lines.push('- **最近提交**：');
    for (const c of recent.slice(0, 6)) lines.push(`  - \`${c.sha}\` ${c.date} ${c.subject}`);
  }
  lines.push('');
  lines.push('> 本区块由 `scripts/sync_project_docs.mjs` 自动生成，请勿手改。');
  return lines.join('\n');
}

/* ---------------- 写回 ---------------- */

const JOBS = [
  { file: 'README.md', blocks: { README: readmeBlock(), 'README-TESTS': readmeTestsBlock() } },
  { file: 'PROJECT_MEMORY.md', blocks: { PROJECT_MEMORY: projectMemoryBlock() } },
];

let changed = 0;
let missing = 0;
for (const job of JOBS) {
  if (!fs.existsSync(job.file)) {
    console.log(`[skip] ${job.file} 不存在`);
    continue;
  }
  const before = fs.readFileSync(job.file, 'utf8');
  const eol = before.includes('\r\n') ? '\r\n' : '\n';
  let after = before.replace(/\r\n/g, '\n');
  for (const [id, body] of Object.entries(job.blocks)) {
    const re = new RegExp(`<!-- AUTO:${id}:START -->[\\s\\S]*?<!-- AUTO:${id}:END -->`);
    if (!re.test(after)) {
      console.log(`[warn] ${job.file} 里找不到 AUTO:${id} 标记，跳过`);
      missing++;
      continue;
    }
    after = after.replace(re, `<!-- AUTO:${id}:START -->\n${body}\n<!-- AUTO:${id}:END -->`);
  }
  if (eol === '\r\n') after = after.replace(/\n/g, '\r\n');
  if (after !== before) {
    fs.writeFileSync(job.file, after, 'utf8');
    console.log(`[updated] ${job.file}`);
    changed++;
  } else {
    console.log(`[ok] ${job.file} 无变化`);
  }
}

console.log(
  `sync_project_docs: HEAD=${headSha} code=${codeFiles.length} files/${codeLines} lines tests=${testFiles.length}/${testCases} routes=${routes.length} components=${components.length} migrations=${migrations.length} changed=${changed}${missing ? ` missingMarkers=${missing}` : ''}`
);
