// 画面のスレッドから AI 音声の Web Worker（kokoro.worker.ts）を使う。読み込み・生成はすべて Worker の中なので、画面は固まらない。
import type { Clip, EngineLike } from './tts-core.ts';

export interface ClientOptions {
  dtype: 'q8';
  device: 'auto' | 'wasm';
  onProgress: (p: number) => void;
  /** 読み込みをやめる（時間切れ・画面のスレッドに切り替えるとき）。Worker を止めてメモリを返す */
  signal?: AbortSignal;
  /** 読み込んだあとに Worker が止まった（iPhone で裏に回したときのメモリ不足など）。次は読み込みからやり直す */
  onDead?: () => void;
}

/** Worker を起動してモデルを読み込む。読み込めたら生成のエンジンを返す */
export function loadWorkerEngine({ dtype, device, onProgress, signal, onDead }: ClientOptions): Promise<EngineLike> {
  return new Promise((resolve, reject) => {
    let w: Worker;
    try {
      w = new Worker(new URL('./kokoro.worker.ts', import.meta.url), { type: 'module', name: 'kokoro' });
    } catch (e) {
      reject(e);
      return;
    }
    let seq = 0;
    let dead = false;
    const kill = () => {
      dead = true;
      try {
        w.terminate();
      } catch {
        /* noop */
      }
    };
    signal?.addEventListener('abort', () => !loaded && (kill(), reject(new Error('読み込みをやめました'))), { once: true });
    const pending = new Map<number, { ok: (c: Clip) => void; ng: (e: Error) => void; timer: number }>();
    let loaded = false;
    const failAll = (why: string) => {
      for (const [, p] of pending) {
        clearTimeout(p.timer);
        p.ng(new Error(why));
      }
      pending.clear();
    };
    w.onerror = (e) => {
      const why = loaded ? `AI 音声の Worker が止まりました（${e.message || 'メモリ不足の可能性'}）` : `AI 音声の Worker を起動できませんでした（${e.message || 'ファイルを読み込めませんでした'}）`;
      failAll(why);
      kill();
      if (!loaded) reject(new Error(why));
      else onDead?.();
      e.preventDefault();
    };
    w.onmessage = (e: MessageEvent) => {
      const m = e.data;
      if (m.type === 'progress') onProgress(m.p);
      else if (m.type === 'loaded') {
        loaded = true;
        resolve({
          device: m.device,
          generate(text, voice, speed, prio = 2, signal) {
            return new Promise<Clip>((ok, ng) => {
              if (dead) return ng(new Error('AI 音声の Worker が止まっています'));
              if (signal?.aborted) return ng(new DOMException('取り消し', 'AbortError'));
              const id = ++seq;
              // 次の読み上げを押したら、まだ始まっていない生成は取り消す
              signal?.addEventListener(
                'abort',
                () => {
                  const p = pending.get(id);
                  if (!p) return;
                  pending.delete(id);
                  clearTimeout(p.timer);
                  w.postMessage({ type: 'cancel', ids: [id] });
                  p.ng(new DOMException('取り消し', 'AbortError'));
                },
                { once: true },
              );
              // 押した読み上げは 60 秒、先に作っておく分は待ち時間も長いので 10 分まで
              const timer = window.setTimeout(
                () => {
                  pending.delete(id);
                  w.postMessage({ type: 'cancel', ids: [id] });
                  ng(new Error('音声の生成が時間切れになりました'));
                },
                prio >= 2 ? 60_000 : 600_000,
              );
              pending.set(id, { ok, ng, timer });
              w.postMessage({ type: 'gen', id, text, voice, speed, prio });
            });
          },
        });
      } else if (m.type === 'loadError') {
        kill();
        reject(new Error(m.message));
      } else if (m.type === 'audio' || m.type === 'genError') {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        clearTimeout(p.timer);
        if (m.type === 'audio') p.ok({ audio: m.audio, rate: m.rate });
        else p.ng(new Error(m.message));
      }
    };
    w.postMessage({ type: 'load', dtype, device });
  });
}
