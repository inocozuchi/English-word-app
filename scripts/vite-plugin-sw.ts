// ビルド後に dist/ の全ファイルをプリキャッシュする Service Worker（dist/sw.js）を書き出す。
// - インストール時に全ファイルをキャッシュ → 以降は完全オフラインで動く
// - キャッシュ優先。新しい版はバックグラウンドで取得し、次回起動から使われる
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
const LAZY = /^assets\/(kokoro-|ort-wasm|transformers)/;

const SW = (version: string, assets: string[], lazy: string[]) => `// 自動生成（scripts/vite-plugin-sw.ts）
const CACHE = 'ety-${version}';
const AI = 'eigo-ai';
const ASSETS = ${JSON.stringify(assets)};
const LAZY = ${JSON.stringify(lazy)};
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('ety-') && k !== CACHE).map((k) => caches.delete(k))))
      // AI 音声のキャッシュから、今の版で使わなくなったファイルを消す
      .then(() => caches.open(AI))
      .then((c) => c.keys().then((rs) => Promise.all(rs.filter((r) => !LAZY.some((f) => r.url.endsWith(f.slice(1)))).map((r) => c.delete(r)))))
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
    e.respondWith(caches.match('./index.html', { ignoreSearch: true }).then((r) => r || fetch(req)).then(isolate));
    return;
  }
  if (LAZY.some((f) => req.url.endsWith(f.slice(1)))) {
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
      writeFileSync(join(out, 'sw.js'), SW(version, assets, lazy));
      config.logger.info(`sw.js: ${assets.length - 1} files precached, ${lazy.length} cached on first use (version ${version})`);
    },
  };
}
