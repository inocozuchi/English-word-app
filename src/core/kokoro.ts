// AI 音声（kokoro-js / onnx-community/Kokoro-82M-v1.0-ONNX）。Web Worker（kokoro.worker.ts）の中だけで使う
// （モデルの読み込み・生成は数秒かかり、画面と同じスレッドで動かすと画面が固まるため）。
// モデル（q8 で約90MB）は transformers.js が Cache API（transformers-cache）に、声は kokoro-js が（kokoro-voices）に保存するので、
// 2回目からはダウンロードしない。ONNX Runtime の wasm はアプリと一緒に配り、Service Worker が保存する（オフラインでも使える）。
import { KokoroTTS, env } from 'kokoro-js';
import { env as hfEnv } from '@huggingface/transformers';
// ONNX Runtime（wasm と読み込み用の .mjs）はアプリと一緒に配る（既定では CDN の jsdelivr から読むので、オフラインで使えない）。
// Service Worker が初めて使ったときに保存する（scripts/vite-plugin-sw.ts の LAZY）
import ortMjs from '../../node_modules/@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.mjs?url';
import ortWasm from '../../node_modules/@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.wasm?url';

(env as unknown as { wasmPaths: unknown }).wasmPaths = { mjs: new URL(ortMjs, self.location.href).href, wasm: new URL(ortWasm, self.location.href).href };

export const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
export type KDevice = 'webgpu' | 'wasm';

export interface LoadOptions {
  dtype?: 'q8' | 'fp32' | 'fp16' | 'q4' | 'q4f16';
  /** auto: WebGPU が使えれば webgpu、なければ wasm */
  device?: 'auto' | KDevice;
  /** 0〜1 */
  onProgress?: (p: number) => void;
}

/** WebGPU が本当に使えるか（navigator.gpu があってもアダプターが取れない端末がある） */
export async function hasWebGPU(): Promise<boolean> {
  try {
    const gpu = (navigator as any).gpu;
    return !!gpu && !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

export interface Engine {
  device: KDevice;
  generate(text: string, voice: string, speed: number): Promise<{ audio: Float32Array; rate: number }>;
}

/** モデルを読み込む。WebGPU で失敗したら wasm でやり直す */
export async function loadEngine({ dtype = 'q8', device = 'auto', onProgress }: LoadOptions = {}): Promise<Engine> {
  // ファイルごとの進み具合を合計して 0〜1 にする（tokenizer・config・model など）
  const files = new Map<string, { loaded: number; total: number }>();
  const progress_callback = (e: any) => {
    if (e?.status === 'progress' && e.file) {
      files.set(e.file, { loaded: e.loaded ?? 0, total: e.total ?? 0 });
      let l = 0, t = 0;
      for (const f of files.values()) {
        l += f.loaded;
        t += f.total;
      }
      if (t > 0) onProgress?.(Math.min(0.99, l / t));
    }
  };
  // WebGPU → WASM（複数スレッド）→ WASM（1スレッド。iPhone などでメモリが足りないとき）の順に試す
  const order: [KDevice, number | undefined][] = [
    ...((device !== 'wasm' && (await hasWebGPU()) ? [['webgpu', undefined]] : []) as [KDevice, undefined][]),
    ['wasm', undefined],
    ['wasm', 1],
  ];
  let lastErr: unknown;
  for (const [d, threads] of order) {
    try {
      const wasm = hfEnv.backends.onnx.wasm as { numThreads?: number } | undefined;
      if (wasm && threads) wasm.numThreads = threads;
      const tts = await KokoroTTS.from_pretrained(MODEL_ID, { dtype, device: d, progress_callback });
      onProgress?.(1);
      // 推論は同時に1つだけ（ONNX のセッションは並行に走らせない）
      let chain: Promise<unknown> = Promise.resolve();
      return {
        device: d,
        generate(text, voice, speed) {
          const run = chain.then(async () => {
            const raw = await tts.generate(text, { voice: voice as any, speed });
            return { audio: raw.audio as Float32Array, rate: raw.sampling_rate as number };
          });
          chain = run.catch(() => {});
          return run;
        },
      };
    } catch (e) {
      console.error(`[tts] kokoro の読み込みに失敗しました（${d}${threads ? '・1スレッド' : ''}）`, e);
      lastErr = e;
    }
  }
  throw lastErr;
}
