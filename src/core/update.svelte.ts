// 新しい版が入ったのに古い版の画面が動き続けていると、古い版のファイル（あとから読む部分）がもう無くて読み込めない
// （Safari では「Importing a module script failed」）。そのときは1回だけ読み直して新しい版にする。
// クイズ・学習の途中では読み直さず、ホームなどに戻ったときに読み直す。
// 新しい版の Service Worker が入ったら（controllerchange）、アプリを離れたとき（見えないとき）に読み直しておく
// （戻ったときには新しい版。古い版の画面のまま新しい版のファイルを探すことがない）。
import { router } from './router.svelte.ts';

const KEY = 'eq.reloaded.v1';
let pending = false;

/** 読み直してよい画面か（クイズ・学習の途中＝modal ではない） */
const safeNow = () => router.top.kind !== 'modal';

function doReload() {
  try {
    // 同じ起動の中で何度も読み直さない（1分以内にもう一度なら諦める）
    const last = Number(sessionStorage.getItem(KEY) || 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    /* noop */
  }
  location.reload();
  return true;
}

/** 読み込みに失敗したので、新しい版に読み直したい */
export function requestReload(): void {
  pending = true;
  void navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => {});
  if (safeNow()) doReload();
}

/** 読み込みの失敗が「古い版のファイルが無い」ものか */
export const isModuleLoadError = (e: unknown) => /Importing a module script failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Loading chunk/i.test(String((e as Error)?.message ?? e));

/** 起動時に呼ぶ: Vite の読み込み失敗を受け、ホームなどに戻ったら読み直す */
export function initUpdate(): void {
  // preventDefault はしない（すると import() が undefined を返し、読めなかったことが分からなくなる）
  addEventListener('vite:preloadError', () => requestReload());
  const sw = navigator.serviceWorker;
  if (sw) {
    const hadController = !!sw.controller;
    let updated = false;
    sw.addEventListener('controllerchange', () => {
      // 初めて入ったとき（前の版が無い）は読み直さない
      if (hadController) updated = true;
    });
    document.addEventListener('visibilitychange', () => {
      if (updated && document.visibilityState === 'hidden' && safeNow()) {
        updated = false;
        location.reload();
      }
    });
  }
  $effect.root(() => {
    $effect(() => {
      void router.stack.length;
      if (pending && safeNow()) doReload();
    });
  });
}
