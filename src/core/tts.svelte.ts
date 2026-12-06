// 英文の読み上げ（アプリの入り口。どの画面もここを使う）。
//   既定は AI 音声（kokoro-js・ブラウザの中で生成。core/kokoro.ts は使うときだけ読み込む）。
//   設定で「端末の声」にしたとき・対応していないとき・読み込みや生成に失敗したときは Web Speech API（core/speech-web.ts）。
//   初めて使うときはモデル（約90MB）をダウンロードするので、その間は読み上げボタンに「準備中」と進み具合を出す。
import { store } from './store.svelte.ts';
import { TtsCore, voiceFor, audible as audibleClip, type Clip, type SpeakOpts, type TtsStatus, type EngineLike } from './tts-core.ts';
import { canWebSpeak, webSpeak, webStop } from './speech-web.ts';
import { getClip, putClip, hasClip } from './tts-store.ts';
import { requestReload, isModuleLoadError } from './update.svelte.ts';

export { englishVoices, pickVoice, onVoicesChanged, canWebSpeak } from './speech-web.ts';
export { voiceFor };

/** AI 音声の声（設定で選べるもの。アメリカ英語の女性の声だけ・聞き取りやすい順） */
export const AI_VOICES = [
  { id: 'af_heart', label: 'Heart', sub: 'いちばん自然' },
  { id: 'af_bella', label: 'Bella', sub: 'はっきり' },
  { id: 'af_nicole', label: 'Nicole', sub: '落ち着いた' },
  { id: 'af_sarah', label: 'Sarah', sub: 'やわらかい' },
] as const;

class TtsState {
  status = $state<TtsStatus>('idle');
  progress = $state(0);
  device = $state('');
  error = $state('');
  /** 読み込みを待っている読み上げがある */
  waiting = $state(false);
}
export const tts = new TtsState();

/** AI 音声が動く環境か（WebAssembly と Web Audio） */
export const aiSupported = () => typeof window !== 'undefined' && typeof WebAssembly === 'object' && typeof AudioContext === 'function';

// ---- 音を鳴らす（Web Audio） ----
let ctx: AudioContext | null = null;
function audioCtx(): AudioContext {
  if (!ctx) {
    // iOS: 消音スイッチがオンでも鳴らす（Web Speech と同じ聞こえ方に。対応している iOS 17 以降）
    try {
      const s = (navigator as any).audioSession;
      if (s) s.type = 'playback';
    } catch {
      /* noop */
    }
    ctx = new AudioContext();
  }
  return ctx;
}
const buffers = new WeakMap<Float32Array, AudioBuffer>();
/** WebGPU で無音になったら、この起動のあいだは WASM で作る */
let gpuBad = false;
/** iPhone: 押した瞬間に音の再生を許可しておく（生成に数秒かかっても鳴らせるように）。
 *  Web Audio は無音を1つ鳴らし、端末の声（予備）も空の読み上げで許可しておく */
let webPrimed = false;
function unlockAudio() {
  try {
    const ac = audioCtx();
    if (ac.state !== 'running') void ac.resume();
    const b = ac.createBuffer(1, 1, 22050);
    const s = ac.createBufferSource();
    s.buffer = b;
    s.connect(ac.destination);
    s.start(0);
  } catch {
    /* noop */
  }
  if (!webPrimed && canWebSpeak()) {
    webPrimed = true;
    try {
      const u = new SpeechSynthesisUtterance(' ');
      u.volume = 0;
      speechSynthesis.speak(u);
    } catch {
      /* noop */
    }
  }
}
function play(c: Clip, onend: () => void, onfail: (why: string) => void) {
  const ac = audioCtx();
  let buf = buffers.get(c.audio);
  if (!buf) {
    buf = ac.createBuffer(1, c.audio.length, c.rate);
    buf.copyToChannel(c.audio as Float32Array<ArrayBuffer>, 0);
    buffers.set(c.audio, buf);
  }
  const src = ac.createBufferSource();
  src.buffer = buf;
  src.connect(ac.destination);
  let done = false;
  const fin = () => {
    if (done) return;
    done = true;
    onend();
  };
  src.onended = fin;
  if (ac.state !== 'running') void ac.resume();
  src.start();
  // 少し待っても音の再生が始まっていなければ（iOS で止められたまま）、あきらめて端末の声で
  const check = window.setTimeout(() => {
    if (!done && ac.state !== 'running') {
      src.onended = null;
      try {
        src.stop();
      } catch {
        /* noop */
      }
      done = true;
      onfail(`AudioContext が ${ac.state} のまま`);
    }
  }, 700);
  return {
    stop() {
      clearTimeout(check);
      src.onended = null;
      try {
        src.stop();
      } catch {
        /* 始まる前 */
      }
    },
  };
}

/** どの方法で読み込んだか（診断に出す）と、Worker で読めなかった理由 */
export const engineInfo = $state({ mode: '' as '' | 'worker' | 'main', workerError: '' });
/** 時間切れつきで読み込む（進み具合が 90 秒変わらなければ失敗） */
function withWatchdog<T>(start: (progress: (p: number) => void) => Promise<T>, onProgress: (p: number) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let timer = 0;
    const arm = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => reject(new Error('音声モデルの準備が止まりました（時間切れ）')), 90_000);
    };
    arm();
    start((p) => {
      arm();
      onProgress(p);
    }).then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}
/** Worker → 画面のスレッド の順に読み込む */
async function loadAnyEngine(onProgress: (p: number) => void): Promise<EngineLike> {
  const device = store.settings.ttsDevice === 'webgpu' && !gpuBad ? 'auto' : 'wasm';
  if (!mainOnly) {
    try {
      const e = await withWatchdog((pr) => import('./kokoro-client.ts').then(({ loadWorkerEngine }) => loadWorkerEngine({ dtype: 'q8', device, onProgress: pr })), onProgress);
      engineInfo.mode = 'worker';
      engineInfo.workerError = '';
      return e;
    } catch (err) {
      console.error('[tts] Worker で読み込めなかったので、画面のスレッドで読み込みます', err);
      engineInfo.workerError = String((err as Error)?.message ?? err).slice(0, 200);
      // この端末では Worker が使えない（次からは最初から画面のスレッドで）
      mainOnly = true;
      try {
        localStorage.setItem(MAIN_ONLY_KEY, BUILD);
      } catch {
        /* noop */
      }
    }
  }
  let e;
  try {
    e = await withWatchdog((pr) => import('./kokoro.ts').then(({ loadEngine }) => loadEngine({ dtype: 'q8', device, onProgress: pr })), onProgress);
  } catch (err) {
    // 画面のスレッドでも読めない「ファイルが読めない」失敗は、古い版の画面が動いているため → 新しい版に読み直す
    if (isModuleLoadError(err) && isModuleLoadError(engineInfo.workerError)) requestReload();
    throw err;
  }
  engineInfo.mode = 'main';
  return { device: e.device, generate: (text, voice, speed) => e.generate(text, voice, speed) };
}
const MAIN_ONLY_KEY = 'eq.tts.mainOnly.v1';
const BUILD = typeof __BUILD__ === 'string' ? __BUILD__ : 'dev';
let mainOnly = (() => {
  try {
    return localStorage.getItem(MAIN_ONLY_KEY) === BUILD;
  } catch {
    return false;
  }
})();
/** 画面のスレッドで動かしているか（先に作っておく生成は画面が止まるのでしない） */
export const onMainThread = () => engineInfo.mode === 'main';

const core = new TtsCore({
  useAi: () => store.settings.ttsEngine === 'kokoro' && aiSupported(),
  // モデルの読み込み・生成は Web Worker の中（画面は固まらない）。Worker で読めなければ画面のスレッドで読む（iPhone の Safari では
  // Worker の中の import() が失敗することがある）。進み具合が 90 秒変わらなければ失敗にする
  loadEngine: (onProgress) => loadAnyEngine(onProgress),
  store: { get: getClip, put: putClip, has: hasClip },
  play,
  unlock: unlockAudio,
  onBadAudio: () => {
    if (tts.device === 'webgpu') {
      gpuBad = true;
      queueMicrotask(() => core.reset());
    }
  },
  webSpeak,
  webStop,
  onState: (s) => {
    tts.status = s.status;
    tts.progress = s.progress;
    tts.device = s.device;
    tts.error = s.error;
    tts.waiting = s.waiting;
  },
  log: (m, e) => console.error(m, e),
});

/** 読み上げが使えるか（AI 音声か端末の声のどちらか） */
export const canSpeak = () => aiSupported() || canWebSpeak();
/** AI 音声の準備中（読み上げボタンは押せない状態にして「準備中」を出す） */
export const ttsBusy = () => tts.status === 'loading' && store.settings.ttsEngine === 'kokoro';
/** 読み上げを待っている（読み込み中か、音声を作っている） */
export const ttsWorking = () => tts.waiting && store.settings.ttsEngine === 'kokoro';

/** 読み上げる（前の読み上げは止める）。終わったら onend */
export function speak(text: string, onend?: () => void, opts: SpeakOpts = {}) {
  core.speak(text, onend, { ...opts, voiceSetting: store.settings.ttsVoice });
}
/** 次に読む英文を先に作っておく（モデルを読み込み済みのときだけ） */
export function prefetchSpeech(text: string, opts: SpeakOpts = {}) {
  if (onMainThread()) return; // 画面のスレッドで作ると画面が止まるので、押したときだけ作る
  core.prefetch(text, { ...opts, voiceSetting: store.settings.ttsVoice });
}
export function stopSpeaking() {
  core.stop();
}
/** 設定の「先にダウンロード」 */
export function preloadVoice(): Promise<unknown> {
  if (!aiSupported()) return Promise.resolve();
  if (tts.status === 'error') core.reset();
  return core.ensure().catch(() => {});
}

/** モデルがもう保存されているか（transformers.js の Cache API） */
export async function modelCached(): Promise<boolean> {
  try {
    if (typeof caches === 'undefined') return false;
    const c = await caches.open('transformers-cache');
    return (await c.keys()).some((r) => r.url.includes('Kokoro-82M') && /model[^/]*\.onnx/.test(r.url));
  } catch {
    return false;
  }
}

/** 起動時: モデルが保存済みなら、少し待ってから裏で読み込んでおく（初めの1回の待ち時間をなくす。ダウンロードはしない） */
export function initTts() {
  if (!aiSupported()) return;
  setTimeout(async () => {
    if (store.settings.ttsEngine === 'kokoro' && store.settings.audio && tts.status === 'idle' && (await modelCached())) void core.ensure().catch(() => {});
  }, 2500);
}

// ---- 音声の診断（設定の「音声の診断」。どこで止まっているかを1つずつ確かめて見せる） ----
export interface DiagStep {
  id: string;
  label: string;
  state: 'run' | 'ok' | 'ng' | 'info';
  detail: string;
}
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)}MB`;

/** 保存済みのモデルのファイルと大きさ */
export async function modelFiles(): Promise<{ name: string; size: number }[]> {
  try {
    if (typeof caches === 'undefined') return [];
    const c = await caches.open('transformers-cache');
    const out: { name: string; size: number }[] = [];
    for (const r of await c.keys()) {
      if (!r.url.includes('Kokoro-82M')) continue;
      const res = await c.match(r);
      const len = Number(res?.headers.get('content-length')) || (res ? (await res.clone().blob()).size : 0);
      out.push({ name: r.url.split('/').slice(-2).join('/'), size: len });
    }
    return out;
  } catch {
    return [];
  }
}

export async function runDiagnosis(step: (s: DiagStep) => void): Promise<void> {
  // 1. 音を出せるか（Web Audio。小さな「ピッ」）
  unlockAudio();
  try {
    const ac = audioCtx();
    const o = ac.createOscillator();
    const g = ac.createGain();
    g.gain.value = 0.08;
    o.frequency.value = 880;
    o.connect(g).connect(ac.destination);
    o.start();
    o.stop(ac.currentTime + 0.18);
    await new Promise((r) => setTimeout(r, 400));
    step({ id: 'audio', label: '音を出す（ピッと鳴ります）', state: ac.state === 'running' ? 'ok' : 'ng', detail: ac.state === 'running' ? `鳴らせます（${ac.sampleRate}Hz）` : `音の再生が止められています（${ac.state}）。消音スイッチ・音量・ほかのアプリの音を確かめてください` });
  } catch (e) {
    step({ id: 'audio', label: '音を出す', state: 'ng', detail: String(e) });
  }
  // 2. 端末の声（予備）
  step({ id: 'web', label: '端末の声（予備）', state: canWebSpeak() ? 'ok' : 'ng', detail: canWebSpeak() ? '使えます' : 'この端末では使えません' });
  // 3. AI 音声が動く環境か
  const gpu = await (async () => {
    try {
      return !!(await (navigator as any).gpu?.requestAdapter());
    } catch {
      return false;
    }
  })();
  step({
    id: 'env',
    label: 'AI 音声の環境',
    state: aiSupported() ? 'ok' : 'ng',
    detail: aiSupported()
      ? `WASM ${self.crossOriginIsolated ? '（複数スレッド）' : '（1スレッド）'}・WebGPU ${gpu ? 'あり' : 'なし'}・計算のしかた ${store.settings.ttsDevice === 'webgpu' ? 'WebGPU を試す' : 'WASM'}`
      : 'この端末・ブラウザでは使えません（端末の声で読みます）',
  });
  if (!aiSupported()) return;
  // 4. モデルの保存
  const files = await modelFiles();
  const total = files.reduce((n, f) => n + f.size, 0);
  const hasModel = files.some((f) => /\.onnx$/.test(f.name));
  step({ id: 'cache', label: 'モデルの保存', state: hasModel ? 'ok' : 'info', detail: hasModel ? `保存済み ${mb(total)}（${files.length}ファイル）` : 'まだ保存されていません。次の手順でダウンロードします（約90MB）' });
  // 5. 読み込み
  if (tts.status === 'error') core.reset();
  step({ id: 'load', label: 'モデルの読み込み', state: 'run', detail: '読み込み中…' });
  const t0 = performance.now();
  let engine: Awaited<ReturnType<typeof core.ensure>>;
  try {
    engine = await core.ensure();
    step({
      id: 'load',
      label: 'モデルの読み込み',
      state: 'ok',
      detail: `${engine.device === 'webgpu' ? 'WebGPU' : 'WASM'}・${engineInfo.mode === 'main' ? '画面のスレッド（Worker が使えないため。作る間は画面が少し止まります）' : 'Worker（画面は止まりません）'}・${((performance.now() - t0) / 1000).toFixed(1)}秒${engineInfo.workerError ? `\nWorker の失敗: ${engineInfo.workerError}` : ''}`,
    });
  } catch (e) {
    step({ id: 'load', label: 'モデルの読み込み', state: 'ng', detail: `${String((e as Error)?.message ?? e).slice(0, 200)}${engineInfo.workerError ? `\nWorker の失敗: ${engineInfo.workerError}` : ''}` });
    return;
  }
  // 6. 生成
  step({ id: 'gen', label: '音声を作る', state: 'run', detail: '作成中…' });
  const t1 = performance.now();
  let clip: Clip;
  try {
    clip = await engine.generate('Hello! This is a sound check.', voiceFor(store.settings.ttsVoice), 0.95);
  } catch (e) {
    step({ id: 'gen', label: '音声を作る', state: 'ng', detail: String((e as Error)?.message ?? e).slice(0, 200) });
    return;
  }
  let peak = 0;
  for (const v of clip.audio) peak = Math.max(peak, Math.abs(v) || 0);
  const okAudio = audibleClip(clip);
  step({ id: 'gen', label: '音声を作る', state: okAudio ? 'ok' : 'ng', detail: `${((performance.now() - t1) / 1000).toFixed(1)}秒で ${(clip.audio.length / clip.rate).toFixed(1)}秒分・音の大きさ ${peak.toFixed(3)}${okAudio ? '' : '（無音です。「計算のしかた」を WASM にしてください）'}` });
  if (!okAudio) return;
  // 7. 再生
  step({ id: 'play', label: '鳴らす', state: 'run', detail: '再生中…' });
  await new Promise<void>((resolve) => {
    const limit = setTimeout(() => {
      step({ id: 'play', label: '鳴らす', state: 'ng', detail: '再生が終わりませんでした' });
      resolve();
    }, (clip.audio.length / clip.rate) * 1000 + 3000);
    play(
      clip,
      () => {
        clearTimeout(limit);
        step({ id: 'play', label: '鳴らす', state: 'ok', detail: '最後まで再生しました（聞こえなければ音量・消音スイッチ・Bluetooth の接続先を確かめてください）' });
        resolve();
      },
      (why) => {
        clearTimeout(limit);
        step({ id: 'play', label: '鳴らす', state: 'ng', detail: why });
        resolve();
      },
    );
  });
}

// ---- 全部の音声を先に作る（設定。今のモードの英文を Worker で順に作り、この端末に保存する） ----
class PregenState {
  running = $state(false);
  done = $state(0);
  total = $state(0);
  made = $state(0);
  failed = $state(0);
  message = $state('');
}
export const pregen = new PregenState();
let pregenStop = false;

/** 今のモードの英文を全部作る（作ってある分は飛ばす）。押した読み上げのほうを先に作るので、学習中に回しても待たされない */
export async function pregenerateAll(load: () => Promise<{ text: string; rate?: number }[]>) {
  if (pregen.running) return;
  pregen.running = true;
  pregenStop = false;
  pregen.done = pregen.made = pregen.failed = 0;
  pregen.message = '英文を集めています…';
  try {
    const seen = new Set<string>();
    const items = (await load()).filter((x) => x.text && !seen.has(x.text + '|' + x.rate) && seen.add(x.text + '|' + x.rate));
    pregen.total = items.length;
    pregen.message = '';
    for (const it of items) {
      if (pregenStop) break;
      const r = await core.pregen(it.text, { rate: it.rate, voiceSetting: store.settings.ttsVoice });
      // 画面のスレッドで作っているときは、1件ごとに少し休んで画面を動かす（Worker のときは休まない）
      if (onMainThread()) await new Promise((res) => setTimeout(res, 400));
      pregen.done++;
      if (r === 'made') pregen.made++;
      if (r === 'fail') {
        pregen.failed++;
        // AI 音声が使えなくなった（読み込みの失敗など）なら止める
        if (!core.aiActive) {
          pregen.message = 'AI 音声を使えないため止めました';
          break;
        }
      }
    }
    if (!pregenStop && pregen.done >= pregen.total) pregen.message = '全部そろいました';
  } catch (e) {
    pregen.message = String((e as Error)?.message ?? e).slice(0, 120);
  } finally {
    pregen.running = false;
  }
}
export function stopPregenerate() {
  pregenStop = true;
}
export { storeStats, clearStore } from './tts-store.ts';
