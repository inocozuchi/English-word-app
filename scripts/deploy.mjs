// GitHub Pages に出す: dist/ の中身を gh-pages ブランチに置いて push する（先に npm run build）。
//   node scripts/deploy.mjs [コミットメッセージの末尾に足す行…]
// 前の版の assets/ は残す（前の版の sw.js に載っているファイルだけ。それより古いものは消す）。
// 新しい版が出た瞬間にも、まだ動いている前の版の画面が、あとから読むファイル（AI 音声の部品・モードのデータ）を読めるようにするため。
// 消してしまうと、iPhone の Safari では「Importing a module script failed」で AI 音声が読み込めなくなる。
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const dist = join(root, 'dist');
const sh = (cmd, cwd = root) => execSync(cmd, { cwd, stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim();
if (!existsSync(join(dist, 'sw.js'))) throw new Error('dist/ がありません。先に npm run build');

const sha = sh('git rev-parse --short HEAD');
const dir = mkdtempSync(join(tmpdir(), 'gh-pages-'));
sh('git fetch -q origin gh-pages');
sh(`git worktree add -q --detach ${dir} origin/gh-pages`);
try {
  // 前の版のファイル（前の sw.js に載っているもの）
  const prevSw = existsSync(join(dir, 'sw.js')) ? readFileSync(join(dir, 'sw.js'), 'utf8') : '';
  const prev = new Set([...prevSw.matchAll(/"\.\/(assets\/[^"]+)"/g)].map((m) => m[1]));
  const keep = new Map();
  for (const f of prev) if (existsSync(join(dir, f))) keep.set(f, readFileSync(join(dir, f)));
  // 入れ替え
  for (const n of readdirSync(dir)) if (n !== '.git') rmSync(join(dir, n), { recursive: true, force: true });
  cpSync(dist, dir, { recursive: true });
  let kept = 0;
  for (const [f, buf] of keep)
    if (!existsSync(join(dir, f))) {
      writeFileSync(join(dir, f), buf);
      kept++;
    }
  writeFileSync(join(dir, '.nojekyll'), '');
  sh('git add -A', dir);
  if (!sh('git status --porcelain', dir)) console.log('変更なし');
  else {
    const msg = join(dir, '..', `${sha}-msg.txt`);
    writeFileSync(msg, [`GitHub Pages 用のビルド結果（${sha}）`, ...(process.argv.length > 2 ? ['', ...process.argv.slice(2)] : [])].join('\n'));
    sh(`git commit -q -F ${msg}`, dir);
    rmSync(msg);
    for (let i = 0; ; i++) {
      try {
        sh('git push -q origin HEAD:gh-pages', dir);
        break;
      } catch (e) {
        if (i >= 3) throw e;
        execSync(`sleep ${2 ** (i + 1)}`);
      }
    }
    console.log(`gh-pages に出しました（${sha}・前の版のファイル ${kept} 個を残す）`);
  }
} finally {
  sh(`git worktree remove --force ${dir}`);
}
