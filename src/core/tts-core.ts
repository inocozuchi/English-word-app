// 読み上げのしくみ（UI・ブラウザに依存しない部分。tests/tts.test.ts で偽のエンジンを使って試す）。
//   ・AI 音声（kokoro）だけで読む（端末の声は使わない）。モデルを読み込んで生成して鳴らす。
//   ・読み込み・生成に失敗したら、エンジンを作り直してもう1回だけ試す。それでもだめなら知らせて（onError）onend を呼ぶ
//     （失敗を覚えて止めたりはしない＝次に押したらまた読み込みからやり直す）。
//   ・直近に生成した音声は覚えておき（LRU）、同じ英文・同じ声・同じ速さならすぐ鳴らす。
//   ・新しく読む・止めると、前の読み上げの onend を1回だけ呼ぶ。

export type TtsStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface Clip {
  audio: Float32Array;
  rate: number;
}
export interface EngineLike {
  device: string;
  /** prio: 押した読み上げ 2・次の問題を先に作る 1・全部を先に作る 0（Worker の中で高い順に作る） */
  generate(text: string, voice: string, speed: number, prio?: number, signal?: AbortSignal): Promise<Clip>;
}
export interface Playing {
  stop(): void;
}
export interface TtsDeps {
  /** AI 音声が動く環境か */
  useAi(): boolean;
  loadEngine(onProgress: (p: number) => void): Promise<EngineLike>;
  /** 鳴らす（終わったら onend。音を出せなかったら onfail。中で再生の許可のやり直しもする） */
  play(clip: Clip, onend: () => void, onfail: (why: string) => void): Playing;
  /** 鳴らす準備（ユーザーの操作の中で呼ぶ。iOS の音の制限を外す） */
  unlock(): void;
  /** 読めなかった（画面に短く知らせる） */
  onError?(msg: string): void;
  /** 状態が変わったとき（画面の表示用） */
  onState(s: { status: TtsStatus; progress: number; device: string; error: string; waiting: boolean }): void;
  log(msg: string, e: unknown): void;
  /** 作った音声が無音だった（WebGPU なら WASM に切り替えるなど） */
  onBadAudio?(): void;
  /** 作った音声をこの端末に保存する場所（起動し直しても・オフラインでもすぐ鳴る）。省略時はメモリだけ */
  store?: {
    get(key: string): Promise<Clip | null>;
    put(key: string, c: Clip): Promise<void>;
    has(key: string): Promise<boolean>;
  };
}

export interface SpeakOpts {
  rate?: number;
  langs?: readonly string[];
  /** 声（kokoro の voice id）。省略時は langs から（イギリス・NZ・オーストラリアの英語は bf_emma、ほかは af_heart） */
  voice?: string;
}

export const CACHE_SIZE = 30;

/** 音として成り立っているか（無音・NaN の音は失敗にする。WebGPU で起きることがある） */
export function audible(c: Clip): boolean {
  if (!c.audio.length) return false;
  let peak = 0;
  for (let i = 0; i < c.audio.length; i += 4) {
    const v = c.audio[i];
    if (Number.isNaN(v)) return false;
    const a = v < 0 ? -v : v;
    if (a > peak) peak = a;
  }
  return peak > 1e-3;
}

/** 使う声（アメリカ英語の女性の声だけ。聞き取りやすい順） */
export const VOICE_IDS = ['af_heart', 'af_bella', 'af_nicole', 'af_sarah'] as const;
/** 設定の声（知らない声・前の版のイギリス英語や男性の声は af_heart） */
export function voiceFor(setting: string, _langs?: readonly string[]): string {
  return (VOICE_IDS as readonly string[]).includes(setting) ? setting : 'af_heart';
}
/** 保存の鍵（声・速さ・英文） */
export const clipKey = (text: string, voice: string, speed: number) => `${voice}|${speed.toFixed(2)}|${text}`;

export class TtsCore {
  private engine: Promise<EngineLike> | null = null;
  private seq = 0;
  private current: Playing | null = null;
  private pendingEnd: (() => void) | null = null;
  /** 今の読み上げの生成（次を押したら取り消す＝待っている生成で後の読み上げを遅らせない） */
  private abort: AbortController | null = null;
  private cache = new Map<string, Clip>();
  status: TtsStatus = 'idle';
  progress = 0;
  device = '';
  error = '';
  /** 読み込みを待っている読み上げがある（ボタンに「準備中」を出す） */
  waiting = false;

  constructor(private d: TtsDeps) {}

  private emit() {
    this.d.onState({ status: this.status, progress: this.progress, device: this.device, error: this.error, waiting: this.waiting });
  }

  /** モデルを読み込む（読み込み中・済みならそれを返す）。失敗したら次に呼んだときにもう一度読み込む */
  ensure(): Promise<EngineLike> {
    if (this.engine) return this.engine;
    this.status = 'loading';
    this.progress = 0;
    this.error = '';
    this.emit();
    this.engine = this.d
      .loadEngine((p) => {
        this.progress = p;
        this.emit();
      })
      .then((e) => {
        this.status = 'ready';
        this.progress = 1;
        this.device = e.device;
        this.emit();
        return e;
      })
      .catch((err) => {
        this.engine = null;
        this.status = 'error';
        this.error = String((err as Error)?.message ?? err).slice(0, 160);
        this.emit();
        throw err;
      });
    return this.engine;
  }
  /** エンジンを捨てて、次は読み込みからやり直す（設定の「もう一度」・生成の失敗・Worker が止まったとき） */
  reset() {
    this.engine = null;
    this.status = 'idle';
    this.error = '';
    this.emit();
  }
  get aiActive() {
    return this.d.useAi();
  }
  private fail(msg: string, err: unknown) {
    this.d.log(`[tts] ${msg}`, err);
    this.d.onError?.(msg);
  }

  private key(text: string, voice: string, speed: number) {
    return clipKey(text, voice, speed);
  }
  /** 保存してある音声（なければ null） */
  private stored(k: string): Promise<Clip | null> {
    return this.d.store ? this.d.store.get(k).catch(() => null) : Promise.resolve(null);
  }
  private save(k: string, c: Clip) {
    this.remember(k, c);
    void this.d.store?.put(k, c).catch(() => {});
  }
  private remember(k: string, c: Clip) {
    this.cache.delete(k);
    this.cache.set(k, c);
    while (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!);
  }
  cached(text: string, voice: string, speed: number) {
    return this.cache.has(this.key(text, voice, speed));
  }

  /** 前の読み上げを止め、その onend を呼ぶ */
  private interrupt() {
    this.seq++;
    this.abort?.abort();
    this.abort = null;
    this.current?.stop();
    this.current = null;
    const f = this.pendingEnd;
    this.pendingEnd = null;
    if (this.waiting) {
      this.waiting = false;
      this.emit();
    }
    f?.();
  }

  speak(text: string, onend?: () => void, opts: SpeakOpts & { voiceSetting?: string } = {}) {
    if (!text) return;
    this.interrupt();
    if (!this.aiActive) {
      this.fail('この端末・ブラウザでは AI 音声を使えません', null);
      return void onend?.();
    }
    this.d.unlock();
    const token = this.seq;
    const voice = opts.voice ?? voiceFor(opts.voiceSetting ?? 'auto', opts.langs);
    const speed = opts.rate ?? 0.95;
    const k = this.key(text, voice, speed);
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      if (this.pendingEnd === end) this.pendingEnd = null;
      onend?.();
    };
    this.pendingEnd = end;
    const start = (c: Clip) => {
      if (token !== this.seq) return;
      this.current = this.d.play(
        c,
        () => {
          if (token === this.seq) this.current = null;
          end();
        },
        (why) => {
          // 音を出せなかった（iPhone で音の再生が止められたままなど）
          if (token !== this.seq) return;
          this.current = null;
          this.fail('音を出せませんでした（もう一度押してください）', why);
          end();
        },
      );
    };
    const hit = this.cache.get(k);
    if (hit) {
      this.remember(k, hit);
      return start(hit);
    }
    // 読み込み中も生成中も「待っている」（ボタンと画面の上に出す）
    this.waiting = true;
    this.emit();
    const cancelled = () => Object.assign(new Error('取り消し'), { name: 'AbortError' });
    const make = (): Promise<Clip> =>
      this.ensure()
        .then((e) => {
          // 保存の確認・読み込みを待っている間に次の読み上げが押されていたら、作らない
          if (token !== this.seq) throw cancelled();
          const ac = new AbortController();
          this.abort = ac;
          return e.generate(text, voice, speed, 2, ac.signal);
        })
        .then((c) => {
          if (!audible(c)) {
            this.d.onBadAudio?.();
            throw new Error('作った音声が無音でした');
          }
          this.save(k, c);
          return c;
        });
    this.stored(k)
      .then((saved) => {
        if (saved) {
          this.remember(k, saved);
          return saved;
        }
        // 失敗したら、エンジンを作り直して（Worker が止まった・無音だったなど）もう1回だけ試す
        return make().catch((err) => {
          if (token !== this.seq || (err as Error)?.name === 'AbortError') throw err;
          this.d.log('[tts] AI 音声で読めなかったので、作り直してもう一度試します', err);
          this.reset();
          this.waiting = true;
          this.emit();
          return make();
        });
      })
      .then((c) => {
        if (token !== this.seq) return;
        if (this.waiting) {
          this.waiting = false;
          this.emit();
        }
        start(c);
      })
      .catch((err) => {
        // 次の読み上げで取り消した・もう別の読み上げに変わったときは何もしない
        if (token !== this.seq || (err as Error)?.name === 'AbortError') return;
        this.waiting = false;
        this.emit();
        this.fail(`AI 音声を準備できませんでした（${String((err as Error)?.message ?? err).slice(0, 80)}）`, err);
        end();
      });
  }

  /** 先に作っておく（読み込み済みのときだけ。ダウンロードは始めない） */
  prefetch(text: string, opts: SpeakOpts & { voiceSetting?: string } = {}) {
    if (!text || !this.aiActive || this.status !== 'ready' || !this.engine) return;
    const voice = opts.voice ?? voiceFor(opts.voiceSetting ?? 'auto', opts.langs);
    const speed = opts.rate ?? 0.95;
    const k = this.key(text, voice, speed);
    if (this.cache.has(k)) return;
    const engine = this.engine;
    this.stored(k)
      .then((saved) => (saved ? this.remember(k, saved) : engine.then((e) => e.generate(text, voice, speed, 1)).then((c) => audible(c) && this.save(k, c))))
      .catch(() => {});
  }

  /** 全部を先に作る1件分（保存済みなら作らない）。モデルの読み込みもする */
  async pregen(text: string, opts: SpeakOpts & { voiceSetting?: string } = {}): Promise<'saved' | 'made' | 'fail'> {
    if (!text || !this.aiActive) return 'fail';
    const voice = opts.voice ?? voiceFor(opts.voiceSetting ?? 'auto', opts.langs);
    const speed = opts.rate ?? 0.95;
    const k = this.key(text, voice, speed);
    if (this.cache.has(k) || (await this.d.store?.has(k).catch(() => false))) return 'saved';
    try {
      const c = await (await this.ensure()).generate(text, voice, speed, 0);
      if (!audible(c)) return 'fail';
      this.remember(k, c);
      await this.d.store?.put(k, c).catch(() => {});
      return 'made';
    } catch {
      return 'fail';
    }
  }

  stop() {
    this.interrupt();
  }
}
