// 英文の読み上げ（アプリの入り口。どの画面もここを使う）。
//   AI 音声（kokoro-js・ブラウザの中で生成）だけで読む（端末の声＝Web Speech は聞き取りにくいので使わない）。
//   モデルの読み込み・生成は Web Worker の中（core/kokoro-client.ts）。Worker で読めない端末だけ画面のスレッド（core/kokoro.ts）。
//   初めて使うときはモデル（約90MB）をダウンロードするので、その間は読み上げボタンに「準備中」と進み具合を出す。
//   読めなかったときは画面の上に短く知らせ、次に押したときに読み込みからやり直す。
import { store } from './store.svelte.ts';
import { TtsCore, voiceFor, audible as audibleClip, type Clip, type SpeakOpts, type TtsStatus, type EngineLike } from './tts-core.ts';
import { getClip, putClip, hasClip } from './tts-store.ts';
import { requestReload, isModuleLoadError } from './update.svelte.ts';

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
  /** 読めなかったときの知らせ（数秒で消える） */
  notice = $state('');
}
export const tts = new TtsState();
let noticeTimer = 0;
function notify(msg: string) {
  tts.notice = msg;
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => (tts.notice = ''), 5000);
}

/** AI 音声が動く環境か（WebAssembly と Web Audio） */
export const aiSupported = () => typeof window !== 'undefined' && typeof WebAssembly === 'object' && typeof AudioContext === 'function';

// ---- 音を鳴らす（Web Audio） ----
let ctx: AudioContext | null = null;
function audioCtx(): AudioContext {
  // 閉じられていたら作り直す（iOS で長く裏に回したあとなど）
  if (!ctx || ctx.state === 'closed') {
    // iOS: 消音スイッチがオンでも鳴らす（対応している iOS 17 以降）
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
/** iPhone: 押した瞬間に音の再生を許可しておく（生成に数秒かかっても鳴らせるように）。無音を1つ鳴らす */
function unlockAudio() {
  try {
    const ac = audioCtx();
    if (ac.state !== 'running') void ac.resume().catch(() => {});
    const b = ac.createBuffer(1, 1, 22050);
    const s = ac.createBufferSource();
    s.buffer = b;
    s.connect(ac.destination);
    s.start(0);
  } catch {
    /* noop */
  }
}
// 電話・ほかのアプリの音・裏に回したあとで止められた再生を、戻ったときに動かし直す
if (typeof document !== 'undefined')
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && ctx && ctx.state !== 'running' && ctx.state !== 'closed') void ctx.resume().catch(() => {});
  });

function play(c: Clip, onend: () => void, onfail: (why: string) => void) {
  let stopped = false;
  let src: AudioBufferSourceNode | null = null;
  let check = 0;
  const begin = (attempt: number) => {
    const ac = audioCtx();
    let buf = buffers.get(c.audio);
    if (!buf || buf.sampleRate !== c.rate) {
      buf = ac.createBuffer(1, c.audio.length, c.rate);
      buf.copyToChannel(c.audio as Float32Array<ArrayBuffer>, 0);
      buffers.set(c.audio, buf);
    }
    const s = ac.createBufferSource();
    src = s;
    s.buffer = buf;
    s.connect(ac.destination);
    s.onended = () => {
      if (!stopped && src === s) onend();
    };
    if (ac.state !== 'running') void ac.resume().catch(() => {});
    s.start();
    // 音の再生が始まっていなければ（iOS で止められたまま）、もう一度許可を求めて最初から鳴らし直す（2回まで）
    check = window.setTimeout(() => {
      if (stopped || src !== s || ac.state === 'running') return;
      s.onended = null;
      try {
        s.stop();
      } catch {
        /* noop */
      }
      if (attempt < 2) {
        // 閉じる・作り直す（iOS の「interrupted」は作り直すと直ることがある）
        if (attempt === 1) {
          void ac.close().catch(() => {});
          ctx = null;
        }
        begin(attempt + 1);
      } else onfail(`AudioContext が ${ac.state} のまま`);
    }, 800);
  };
  begin(0);
  return {
    stop() {
      stopped = true;
      clearTimeout(check);
      if (src) {
        src.onended = null;
        try {
          src.stop();
        } catch {
          /* 始まる前 */
        }
      }
    },
  };
}

/** どの方法で読み込んだか（診断に出す）と、Worker で読めなかった理由 */
export const engineInfo = $state({ mode: '' as '' | 'worker' | 'main', workerError: '' });
/** 時間切れつきで読み込む（進み具合が 90 秒変わらなければ失敗。やめたら signal で知らせて Worker を止める） */
function withWatchdog<T>(start: (progress: (p: number) => void, signal: AbortSignal) => Promise<T>, onProgress: (p: number) => void): Promise<T> {
  const ac = new AbortController();
  return new Promise<T>((resolve, reject) => {
    let timer = 0;
    const arm = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        ac.abort();
        reject(new Error('音声モデルの準備が止まりました（時間切れ）'));
      }, 90_000);
    };
    arm();
    start((p) => {
      arm();
      onProgress(p);
    }, ac.signal).then(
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
/** あとから読む部分を読み込む（読めなかったら、何が読めなかったかの分かるエラーにする） */
async function lazy<T>(load: () => Promise<T | undefined>, what: string): Promise<T> {
  let m: T | undefined;
  try {
    m = await load();
  } catch (e) {
    throw new Error(`${what}を読み込めませんでした（${String((e as Error)?.message ?? e).slice(0, 120)}）`);
  }
  if (!m) throw new Error(`${what}を読み込めませんでした（Importing a module script failed）`);
  return m;
}
/** Worker → 画面のスレッド の順に読み込む */
async function loadAnyEngine(onProgress: (p: number) => void): Promise<EngineLike> {
  const device = store.settings.ttsDevice === 'webgpu' && !gpuBad ? 'auto' : 'wasm';
  let workerErr: unknown = null;
  if (!mainOnly) {
    try {
      const { loadWorkerEngine } = await lazy(() => import('./kokoro-client.ts'), 'AI 音声の部品');
      const e = await withWatchdog((pr, signal) => loadWorkerEngine({ dtype: 'q8', device, onProgress: pr, signal, onDead: () => core.reset() }), onProgress);
      engineInfo.mode = 'worker';
      engineInfo.workerError = '';
      return e;
    } catch (err) {
      workerErr = err;
      console.error('[tts] Worker で読み込めなかったので、画面のスレッドで読み込みます', err);
      engineInfo.workerError = String((err as Error)?.message ?? err).slice(0, 200);
    }
  }
  let e;
  try {
    const { loadEngine } = await lazy(() => import('./kokoro.ts'), 'AI 音声の部品');
    e = await withWatchdog((pr) => loadEngine({ dtype: 'q8', device, onProgress: pr }), onProgress);
  } catch (err) {
    // どちらも「ファイルが読めない」: 古い版の画面が動いていて、その版のファイルがもう無い → 新しい版に読み直す
    if (isModuleLoadError(err) && (mainOnly || isModuleLoadError(workerErr))) requestReload();
    throw err;
  }
  // Worker では読めず、画面のスレッドでは読めた: この端末では Worker が使えない（このビルドのあいだは最初から画面のスレッドで）
  if (workerErr) {
    mainOnly = true;
    try {
      localStorage.setItem(MAIN_ONLY_KEY, BUILD);
    } catch {
      /* noop */
    }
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
  useAi: aiSupported,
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
  onError: notify,
  onState: (s) => {
    tts.status = s.status;
    tts.progress = s.progress;
    tts.device = s.device;
    tts.error = s.error;
    tts.waiting = s.waiting;
  },
  log: (m, e) => console.error(m, e),
});

/** 読み上げが使えるか（AI 音声が動く環境か） */
export const canSpeak = aiSupported;
/** AI 音声の準備中（読み上げボタンは押せない状態にして「準備中」を出す） */
export const ttsBusy = () => tts.status === 'loading';
/** 読み上げを待っている（読み込み中か、音声を作っている） */
export const ttsWorking = () => tts.waiting;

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
    if (store.settings.audio && tts.status === 'idle' && (await modelCached())) void core.ensure().catch(() => {});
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
  // 2. AI 音声が動く環境か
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
      : 'この端末・ブラウザでは使えません（WebAssembly か Web Audio がありません）',
  });
  if (!aiSupported()) return;
  // 3. モデルの保存
  const files = await modelFiles();
  const total = files.reduce((n, f) => n + f.size, 0);
  const hasModel = files.some((f) => /\.onnx$/.test(f.name));
  step({ id: 'cache', label: 'モデルの保存', state: hasModel ? 'ok' : 'info', detail: hasModel ? `保存済み ${mb(total)}（${files.length}ファイル）` : 'まだ保存されていません。次の手順でダウンロードします（約90MB）' });
  // 4. 読み込み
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
  // 5. 生成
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
  // 6. 再生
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
        // モデルを読み込めなかったなら止める（次に「作り始める」でやり直せる）
        if (tts.status === 'error') {
          pregen.message = `AI 音声を準備できなかったため止めました${tts.error ? '（' + tts.error + '）' : ''}`;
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
