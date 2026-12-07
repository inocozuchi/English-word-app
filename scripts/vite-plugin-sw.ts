// ビルド後に dist/ の全ファイルをプリキャッシュする Service Worker（dist/sw.js）を書き出す。
// - インストール時に全ファイルをキャッシュ → 以降は完全オフラインで動く
// - キャッシュ優先。新しい版はバックグラウンドで取得し、次回起動から使われる
// - 前の版のキャッシュは1つ残す（新しい版が入った瞬間にも、まだ動いている前の版の画面があとから読むファイル
//   ＝AI 音声の部品・モードのデータを読めるように。消すとSafari では「Importing a module script failed」になる）
// - AI 音声（kokoro のチャンク・ONNX Runtime の wasm 約21MB）は使う人だけが読むので、最初からは入れない。
//   初めて読んだときに別のキャッシュ（eigo-ai）に入れ、以後はオフラインでも使える（モデル本体は transformers.js が保存する）
import type { Plugin, ResolvedConfig } from 'vite';
import { readdirSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** 使うときだけ読むファイル（AI 音声） */
const LAZY = /^assets\/(kokoro|ort-wasm|transformers)/;

const SW = (version: string, assets: string[], lazy: string[]) => `// 自動生成（scripts/vite-plugin-sw.ts）
const CACHE = 'ety-${version}';
const AI = 'eigo-ai';
const ASSETS = ${JSON.stringify(assets)};
const LAZY = ${JSON.stringify(lazy)};
const META = './__lazy-versions';
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(ASSETS))
      // AI 音声を使っている端末なら、新しい版の AI 音声のファイルも先に入れておく（更新のあともオフラインで読める）。失敗しても入れる
      .then(() => caches.open(AI))
      .then((c) => c.keys().then((rs) => {
        if (!rs.some((r) => !r.url.endsWith('__lazy-versions'))) return;
        const have = new Set(rs.map((r) => new URL(r.url).pathname));
        return Promise.all(LAZY.filter((f) => !have.has(new URL(f, self.registration.scope).pathname)).map((f) => fetch(f).then((r) => r.ok && c.put(f, r)).catch(() => {})));
      }))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      // 今の版と、その1つ前の版のキャッシュを残す（keys は作った順）
      .then((keys) => {
        const old = keys.filter((k) => k.startsWith('ety-') && k !== CACHE);
        return Promise.all(old.slice(0, -1).map((k) => caches.delete(k)));
      })
      // AI 音声のキャッシュから、今の版と1つ前の版のどちらでも使わないファイルを消す
      .then(() => caches.open(AI))
      .then(async (c) => {
        const meta = await c.match(META).then((r) => (r ? r.json() : null)).catch(() => null);
        const prev = meta && meta.version !== CACHE ? meta.files : meta?.prev ?? [];
        const keep = new Set([...LAZY, ...prev].map((f) => new URL(f, self.registration.scope).pathname));
        keep.add(new URL(META, self.registration.scope).pathname);
        const rs = await c.keys();
        await Promise.all(rs.filter((r) => !keep.has(new URL(r.url).pathname)).map((r) => c.delete(r)));
        await c.put(META, new Response(JSON.stringify({ version: CACHE, files: LAZY, prev }), { headers: { 'content-type': 'application/json' } }));
      })
      .catch(() => {})
      .then(() => self.clients.claim()),
  );
});
// ページに COOP / COEP を付ける（cross-origin isolated）。GitHub Pages はヘッダーを付けられないので Service Worker で付ける。
// これで SharedArrayBuffer が使え、AI 音声（ONNX Runtime の wasm）が複数のスレッドで速く動く。
// 外のサーバー（Firestore・Hugging Face）へは CORS の fetch だけなので require-corp でも読める
const isolate = (r) => {
  if (!r || r.type === 'opaque' || r.status === 0) return r;
  const h = new Headers(r.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
};
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  if (req.mode === 'navigate') {
    // 今の版の index.html（前の版のキャッシュも残っているので、今の版のキャッシュから）
    e.respondWith(caches.open(CACHE).then((c) => c.match('./index.html', { ignoreSearch: true })).then((r) => r || fetch(req)).then(isolate));
    return;
  }
  // AI 音声のファイル（今の版のものも前の版のものも、assets/ の名前で見分ける）
  if (/^(kokoro|ort-wasm|transformers)/.test(new URL(req.url).pathname.split('/assets/')[1] || '')) {
    e.respondWith(
      caches.open(AI).then((c) =>
        c.match(req, { ignoreSearch: true }).then(
          (r) => r || fetch(req).then((res) => (res.ok && c.put(req, res.clone()).catch(() => {}), res)),
        ),
      ).then(isolate),
    );
    return;
  }
  // 同じサイトのファイルにも付ける（ワーカーのスクリプトは付いていないと読めない）
  e.respondWith(caches.match(req, { ignoreSearch: true }).then((r) => r || fetch(req)).then(isolate));
});
`;

export function serviceWorker(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'precache-sw',
    apply: 'build',
    configResolved(c) {
      config = c;
    },
    closeBundle() {
      const out = config.build.outDir;
      const files = walk(out)
        .map((p) => relative(out, p).split(sep).join('/'))
        // データの説明・検査スクリプト（data/imagelink/README.md・validate.py）は配るがキャッシュしない
        .filter((f) => f !== 'sw.js' && !f.endsWith('.map') && !f.endsWith('.md') && !f.endsWith('.py'))
        .sort();
      const hash = createHash('sha256');
      for (const f of files) hash.update(f).update(readFileSync(join(out, f)));
      const version = hash.digest('hex').slice(0, 12);
      const lazy = files.filter((f) => LAZY.test(f)).map((f) => './' + f);
      const assets = ['./', ...files.filter((f) => !LAZY.test(f)).map((f) => './' + f)];
      const code = SW(version, assets, lazy);
      // 書き間違い（テンプレート文字列の中の \ など）で壊れた sw.js を出さない（壊れていると Service Worker が入らない）
      try {
        new Function(code);
      } catch (e) {
        throw new Error(`sw.js の文法エラー: ${(e as Error).message}`);
      }
      writeFileSync(join(out, 'sw.js'), code);
      config.logger.info(`sw.js: ${assets.length - 1} files precached, ${lazy.length} cached on first use (version ${version})`);
    },
  };
}
