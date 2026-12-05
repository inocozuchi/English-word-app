// 作った AI 音声をこの端末に保存する（Cache API「eigo-tts-audio」）。16bit にして半分の大きさで持つ。
// 鍵は「声|速さ|英文」。起動し直しても・オフラインでもすぐ鳴る。「全部の音声を先に作る」もここに貯める。
import type { Clip } from './tts-core.ts';

const NAME = 'eigo-tts-audio';
const url = (key: string) => `${location.origin}/__tts/${encodeURIComponent(key)}`;
let cache: Promise<Cache> | null = null;
const open = () => (cache ??= caches.open(NAME));

export const storeAvailable = () => typeof caches !== 'undefined' && typeof location !== 'undefined';

export async function getClip(key: string): Promise<Clip | null> {
  if (!storeAvailable()) return null;
  const r = await (await open()).match(url(key));
  if (!r) return null;
  const rate = Number(r.headers.get('x-rate')) || 24000;
  const pcm = new Int16Array(await r.arrayBuffer());
  const audio = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) audio[i] = pcm[i] / 32768;
  return { audio, rate };
}

export async function putClip(key: string, c: Clip): Promise<void> {
  if (!storeAvailable()) return;
  const pcm = new Int16Array(c.audio.length);
  for (let i = 0; i < c.audio.length; i++) {
    const v = Math.max(-1, Math.min(1, c.audio[i] || 0));
    pcm[i] = v < 0 ? v * 32768 : v * 32767;
  }
  await (await open()).put(url(key), new Response(pcm.buffer, { headers: { 'content-type': 'application/octet-stream', 'x-rate': String(c.rate), 'content-length': String(pcm.byteLength) } }));
}

export async function hasClip(key: string): Promise<boolean> {
  if (!storeAvailable()) return false;
  return !!(await (await open()).match(url(key)));
}

/** 保存している数と大きさ（バイト） */
export async function storeStats(): Promise<{ count: number; bytes: number }> {
  if (!storeAvailable()) return { count: 0, bytes: 0 };
  const c = await open();
  const keys = await c.keys();
  let bytes = 0;
  for (const r of keys) {
    const res = await c.match(r);
    bytes += Number(res?.headers.get('content-length')) || 0;
  }
  return { count: keys.length, bytes };
}

export async function clearStore(): Promise<void> {
  if (!storeAvailable()) return;
  cache = null;
  await caches.delete(NAME);
}
