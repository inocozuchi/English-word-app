import { describe, it, expect, vi } from 'vitest';
import { TtsCore, voiceFor, CACHE_SIZE, type TtsDeps, type Clip } from '../src/core/tts-core.ts';

const flush = () => new Promise((r) => setTimeout(r, 0));
function setup(over: Partial<TtsDeps> = {}) {
  const played: { clip: Clip; end: () => void; fail: (why: string) => void; stopped: boolean }[] = [];
  const errors: string[] = [];
  const gen = vi.fn(async (text: string, voice: string, speed: number) => ({ audio: new Float32Array([text.length, speed]), rate: 24000, voice }) as Clip);
  let loads = 0;
  const states: string[] = [];
  const d: TtsDeps = {
    useAi: () => true,
    loadEngine: async (onProgress) => {
      loads++;
      onProgress(0.5);
      return { device: 'wasm', generate: gen };
    },
    play: (clip, end, fail) => {
      const p = { clip, end, fail, stopped: false };
      played.push(p);
      return { stop: () => (p.stopped = true) };
    },
    unlock: () => {},
    onError: (m) => errors.push(m),
    onState: (s) => states.push(s.status),
    log: () => {},
    ...over,
  };
  const core = new TtsCore(d);
  return { core, played, errors, gen, states, loads: () => loads };
}

describe('読み上げ（AI 音声だけ）', () => {
  it('声: アメリカ英語の女性の声だけ', () => {
    // アメリカ英語の女性の声だけ（前の版の自動・イギリス英語・男性の声は Heart）
    expect(voiceFor('auto', ['en-NZ', 'en-GB', 'en'])).toBe('af_heart');
    expect(voiceFor('bf_emma')).toBe('af_heart');
    expect(voiceFor('am_adam')).toBe('af_heart');
    expect(voiceFor('af_bella')).toBe('af_bella');
  });
  it('初回はモデルを読み込んで（準備中→準備完了）生成して鳴らし、同じ英文は生成しなおさない', async () => {
    const { core, played, gen, states, loads } = setup();
    const end = vi.fn();
    core.speak('Hello there.', end, { rate: 1 });
    expect(core.waiting).toBe(true);
    await flush();
    await flush();
    expect(states).toContain('loading');
    expect(core.status).toBe('ready');
    expect(played).toHaveLength(1);
    played[0].end();
    expect(end).toHaveBeenCalledTimes(1);
    core.speak('Hello there.', undefined, { rate: 1 });
    expect(played).toHaveLength(2); // すぐ鳴る（覚えている）
    expect(gen).toHaveBeenCalledTimes(1);
    expect(loads()).toBe(1);
  });
  it('速さ・声が違えば別に作る。覚えておくのは直近の決まった数だけ', async () => {
    const { core, gen } = setup();
    core.speak('a', undefined, { rate: 1 });
    await flush();
    await flush();
    core.speak('a', undefined, { rate: 0.75 });
    await flush();
    expect(gen).toHaveBeenCalledTimes(2);
    for (let i = 0; i < CACHE_SIZE + 5; i++) {
      core.speak('t' + i, undefined, { rate: 1 });
      await flush();
    }
    expect(core.cached('a', 'af_heart', 1)).toBe(false);
    expect(core.cached('t' + (CACHE_SIZE + 4), 'af_heart', 1)).toBe(true);
  });
  it('止める・次を読むと、前の読み上げを止めて onend を1回だけ呼ぶ', async () => {
    const { core, played } = setup();
    const end1 = vi.fn();
    core.speak('one', end1);
    await flush();
    await flush();
    core.speak('two');
    expect(played[0].stopped).toBe(true);
    expect(end1).toHaveBeenCalledTimes(1);
    played[0].end(); // 止めたあとの終わりの知らせでは呼ばない
    expect(end1).toHaveBeenCalledTimes(1);
  });
  it('生成中に止めたら鳴らさない', async () => {
    const { core, played } = setup();
    const end = vi.fn();
    core.speak('late', end);
    core.stop();
    expect(end).toHaveBeenCalledTimes(1);
    await flush();
    await flush();
    expect(played).toHaveLength(0);
  });
  it('モデルを読み込めなければ、もう1回だけ読み込み直し、だめなら知らせて onend。次に押したらまた読み込む', async () => {
    let n = 0;
    const { core, played, errors, states } = setup({
      loadEngine: async () => {
        n++;
        throw new Error('Importing a module script failed.');
      },
    });
    const end = vi.fn();
    core.speak('fallback', end);
    for (let i = 0; i < 6; i++) await flush();
    expect(n).toBe(2);
    expect(played).toHaveLength(0);
    expect(end).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/AI 音声を準備できませんでした/);
    expect(states.at(-1)).toBe('error');
    expect(core.waiting).toBe(false);
    // 失敗を覚えて止めない（次に押したら読み込みから）
    core.speak('again');
    for (let i = 0; i < 6; i++) await flush();
    expect(n).toBe(4);
  });
  it('1回目の読み込みに失敗しても、2回目で読めれば鳴らす', async () => {
    let n = 0;
    const gen = async () => ({ audio: new Float32Array([0.5, 0.5]), rate: 24000 });
    const { core, played, errors } = setup({
      loadEngine: async () => {
        if (++n === 1) throw new Error('flaky');
        return { device: 'wasm', generate: gen };
      },
    });
    core.speak('retry');
    for (let i = 0; i < 6; i++) await flush();
    expect(n).toBe(2);
    expect(played).toHaveLength(1);
    expect(errors).toEqual([]);
  });
  it('生成に失敗したら（Worker が止まったなど）エンジンを作り直してもう一度作る', async () => {
    let loads = 0;
    let gens = 0;
    const { core, played } = setup({
      loadEngine: async () => {
        loads++;
        return {
          device: 'wasm',
          generate: async () => {
            if (++gens === 1) throw new Error('AI 音声の Worker が止まっています');
            return { audio: new Float32Array([0.5, 0.5]), rate: 24000 };
          },
        };
      },
    });
    core.speak('x');
    for (let i = 0; i < 6; i++) await flush();
    expect(loads).toBe(2);
    expect(played).toHaveLength(1);
  });
  it('AI 音声が動かない環境では読み込まず、知らせて onend', async () => {
    const { core, errors, loads } = setup({ useAi: () => false });
    const end = vi.fn();
    core.speak('system', end);
    await flush();
    expect(errors).toHaveLength(1);
    expect(end).toHaveBeenCalledTimes(1);
    expect(loads()).toBe(0);
  });
  it('先に作る（読み込み済みのときだけ。ダウンロードは始めない）', async () => {
    const { core, gen, loads } = setup();
    core.prefetch('next one');
    expect(loads()).toBe(0);
    await core.ensure();
    core.prefetch('next one');
    await flush();
    expect(gen).toHaveBeenCalledTimes(1);
    expect(core.cached('next one', 'af_heart', 0.95)).toBe(true);
  });
  it('作った音声が無音なら知らせ（WebGPU なら WASM に切り替えるため）、作り直してもう一度。無音は覚えない', async () => {
    const bad = vi.fn();
    const { core, errors, played } = setup({
      loadEngine: async () => ({ device: 'webgpu', generate: async () => ({ audio: new Float32Array(2400), rate: 24000 }) }),
      onBadAudio: bad,
    });
    const end = vi.fn();
    core.speak('silent', end);
    for (let i = 0; i < 6; i++) await flush();
    expect(played).toHaveLength(0);
    expect(bad).toHaveBeenCalledTimes(2);
    expect(errors).toHaveLength(1);
    expect(end).toHaveBeenCalledTimes(1);
    expect(core.cached('silent', 'af_heart', 0.95)).toBe(false);
  });
  it('音を出せなかったら（iPhone で再生が止められたままなど）知らせて onend', async () => {
    const { core, errors, played } = setup();
    const end = vi.fn();
    core.speak('blocked', end);
    await flush();
    await flush();
    played[0].fail('AudioContext が suspended のまま');
    expect(errors[0]).toMatch(/音を出せませんでした/);
    expect(end).toHaveBeenCalledTimes(1);
  });
  it('生成中も「待っている」になる（ボタンに作成中を出す）', async () => {
    const { core } = setup();
    await core.ensure();
    core.speak('gen');
    expect(core.waiting).toBe(true);
    await flush();
    expect(core.waiting).toBe(false);
  });
});

describe('読み上げ: すばやく押し直したとき', () => {
  it('前の読み上げの生成は取り消し（後の読み上げを待たせない）、エラーにしない', async () => {
    const signals: AbortSignal[] = [];
    const logs: string[] = [];
    let release: (() => void) | null = null;
    const core = new TtsCore({
      useAi: () => true,
      loadEngine: async () => ({
        device: 'wasm',
        generate: (text, _v, speed, _p, signal) =>
          new Promise((ok, ng) => {
            if (signal) signals.push(signal);
            signal?.addEventListener('abort', () => ng(Object.assign(new Error('abort'), { name: 'AbortError' })));
            release = () => ok({ audio: new Float32Array([0.5, speed]), rate: 24000 });
          }),
      }),
      play: (_c, end) => (setTimeout(end, 0), { stop() {} }),
      unlock() {},
      onError: () => logs.push('error'),
      onState() {},
      log: (m) => logs.push(m),
    });
    core.speak('one');
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    core.speak('two');
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
    (release as unknown as () => void)();
    await new Promise((r) => setTimeout(r, 0));
    expect(logs).toEqual([]); // 取り消しはエラーにしない
  });
});
