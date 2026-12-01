// 英文の読み上げ（アプリの入り口。どの画面もここを使う）。
//   既定は AI 音声（kokoro-js・ブラウザの中で生成。core/kokoro.ts は使うときだけ読み込む）。
//   設定で「端末の声」にしたとき・対応していないとき・読み込みや生成に失敗したときは Web Speech API（core/speech-web.ts）。
//   初めて使うときはモデル（約90MB）をダウンロードするので、その間は読み上げボタンに「準備中」と進み具合を出す。
import { store } from './store.svelte.ts';
import { TtsCore, voiceFor, type Clip, type SpeakOpts, type TtsStatus } from './tts-core.ts';
import { canWebSpeak, webSpeak, webStop } from './speech-web.ts';

export { englishVoices, pickVoice, onVoicesChanged, canWebSpeak } from './speech-web.ts';
export { voiceFor };

/** AI 音声の声（設定で選べるもの。聞き取りやすい順） */
export const AI_VOICES = [
  { id: 'auto', label: '自動', sub: 'アメリカ英語は Heart、イギリス・NZ 英語を使うモードは Emma' },
  { id: 'af_heart', label: 'Heart', sub: 'アメリカ・女性' },
  { id: 'af_bella', label: 'Bella', sub: 'アメリカ・女性' },
  { id: 'am_michael', label: 'Michael', sub: 'アメリカ・男性' },
  { id: 'am_adam', label: 'Adam', sub: 'アメリカ・男性' },
  { id: 'bf_emma', label: 'Emma', sub: 'イギリス・女性' },
  { id: 'bm_george', label: 'George', sub: 'イギリス・男性' },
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
function play(c: Clip, onend: () => void) {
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
  if (ac.state === 'suspended') void ac.resume();
  src.start();
  return {
    stop() {
      src.onended = null;
      try {
        src.stop();
      } catch {
        /* 始まる前 */
      }
    },
  };
}

const core = new TtsCore({
  useAi: () => store.settings.ttsEngine === 'kokoro' && aiSupported(),
  loadEngine: (onProgress) =>
    // 止まったままにしない: 進み具合が 90 秒変わらなければ失敗にする（端末の声で読む）。生成は 1 回 60 秒まで
    new Promise((resolve, reject) => {
      let timer = 0;
      const arm = () => {
        clearTimeout(timer);
        timer = window.setTimeout(() => reject(new Error('音声モデルの準備が止まりました（時間切れ）')), 90_000);
      };
      arm();
      import('./kokoro.ts')
        .then(({ loadEngine }) =>
          loadEngine({
            dtype: 'q8',
            device: store.settings.ttsDevice === 'wasm' ? 'wasm' : 'auto',
            onProgress: (p) => {
              arm();
              onProgress(p);
            },
          }),
        )
        .then((e) => {
          clearTimeout(timer);
          resolve({
            device: e.device,
            generate: (text, voice, speed) =>
              Promise.race([
                e.generate(text, voice, speed),
                new Promise<never>((_, rej) => setTimeout(() => rej(new Error('音声の生成が時間切れになりました')), 60_000)),
              ]),
          });
        })
        .catch((err) => {
          clearTimeout(timer);
          reject(err);
        });
    }),
  play,
  unlock: () => {
    try {
      const ac = audioCtx();
      if (ac.state === 'suspended') void ac.resume();
    } catch {
      /* noop */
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

/** 読み上げる（前の読み上げは止める）。終わったら onend */
export function speak(text: string, onend?: () => void, opts: SpeakOpts = {}) {
  core.speak(text, onend, { ...opts, voiceSetting: store.settings.ttsVoice });
}
/** 次に読む英文を先に作っておく（モデルを読み込み済みのときだけ） */
export function prefetchSpeech(text: string, opts: SpeakOpts = {}) {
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
