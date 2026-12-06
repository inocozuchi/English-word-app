/// <reference lib="webworker" />
// AI 音声の Web Worker。モデルの読み込みと音声の生成をすべてここで行う（画面のスレッドは止めない＝クイズ中に固まらない）。
// 受け取るもの: { type: 'load', dtype, device } / { type: 'gen', id, text, voice, speed, prio } / { type: 'cancel', ids }
// 返すもの:     { type: 'progress', p } / { type: 'loaded', device } / { type: 'loadError', message }
//               { type: 'audio', id, audio, rate }（audio は Float32Array を移す）/ { type: 'genError', id, message }
// 生成は1つずつ。待っている依頼は prio の高い順（押した読み上げ > 先に作っておく分）。
import { loadEngine, type Engine } from './kokoro.ts';
import { env as hfEnv } from '@huggingface/transformers';

// Safari（WebKit）: Worker の中で ONNX Runtime が複数スレッド用の入れ子の Worker を作ると読み込みに失敗することがあるので、
// 最初から1スレッドにする（ONNX Runtime の初期化は1回きりで、失敗のあとにスレッド数を変えてもやり直せないため）
const ua = self.navigator?.userAgent ?? '';
if (/AppleWebKit/.test(ua) && !/Chrome|Chromium|Edg|Android/.test(ua)) {
  const wasm = hfEnv.backends.onnx.wasm as { numThreads?: number } | undefined;
  if (wasm) wasm.numThreads = 1;
}

declare const self: DedicatedWorkerGlobalScope;

interface Job {
  id: number;
  text: string;
  voice: string;
  speed: number;
  prio: number;
}
let engine: Engine | null = null;
let loading: Promise<Engine> | null = null;
const queue: Job[] = [];
let busy = false;
const msg = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 300);

async function pump() {
  if (busy || !engine) return;
  busy = true;
  while (queue.length) {
    const j = queue.shift()!;
    try {
      const c = await engine.generate(j.text, j.voice, j.speed);
      const audio = new Float32Array(c.audio); // 自分のバッファにして移す
      self.postMessage({ type: 'audio', id: j.id, audio, rate: c.rate }, [audio.buffer]);
    } catch (e) {
      self.postMessage({ type: 'genError', id: j.id, message: msg(e) });
    }
  }
  busy = false;
}

self.onmessage = (e: MessageEvent) => {
  const m = e.data;
  if (m.type === 'load') {
    if (!loading) {
      loading = loadEngine({ dtype: m.dtype, device: m.device, onProgress: (p) => self.postMessage({ type: 'progress', p }) });
      loading.then(
        (en) => {
          engine = en;
          self.postMessage({ type: 'loaded', device: en.device });
          void pump();
        },
        (err) => {
          loading = null;
          self.postMessage({ type: 'loadError', message: msg(err) });
        },
      );
    } else if (engine) self.postMessage({ type: 'loaded', device: engine.device });
  } else if (m.type === 'gen') {
    queue.push(m as Job);
    queue.sort((a, b) => b.prio - a.prio);
    void pump();
  } else if (m.type === 'cancel') {
    const ids = new Set<number>(m.ids);
    for (let i = queue.length - 1; i >= 0; i--) if (ids.has(queue[i].id)) queue.splice(i, 1);
  }
};
