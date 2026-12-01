<script lang="ts">
  // 設定 → 読み上げの声（AI 音声 kokoro / 端末の声、声の種類、計算のしかた、先にダウンロード、試しに聞く）
  import Segmented from './Segmented.svelte';
  import { store, updateSettings } from '../core/store.svelte.ts';
  import { tts, AI_VOICES, aiSupported, preloadVoice, modelCached, speak, stopSpeaking, ttsBusy } from '../core/tts.svelte.ts';
  import { onMount } from 'svelte';

  const s = $derived(store.settings);
  let cached = $state(false);
  onMount(() => {
    modelCached().then((c) => (cached = c));
  });
  $effect(() => {
    if (tts.status === 'ready') cached = true;
  });
  const statusText = $derived(
    tts.status === 'loading'
      ? `ダウンロード・準備中… ${Math.round(tts.progress * 100)}%`
      : tts.status === 'ready'
        ? `準備できています（${tts.device === 'webgpu' ? 'WebGPU' : 'WASM'}）`
        : tts.status === 'error'
          ? `使えませんでした（端末の声で読みます）${tts.error ? '：' + tts.error : ''}`
          : cached
            ? 'この端末に保存済み（すぐ使えます）'
            : 'まだダウンロードしていません（初めて読むときに約90MB）',
  );
  function sample() {
    stopSpeaking();
    speak('Hi! This is how I sound. Let\'s practice English together.', undefined, { rate: 0.95 });
  }
</script>

<div class="ui-group">
  <div class="ui-item col">
    <div class="ui-line"><span>声の種類</span></div>
    <Segmented
      options={[{ value: 'kokoro', label: 'AI 音声' }, { value: 'system', label: '端末の声' }]}
      value={s.ttsEngine}
      onchange={(v) => {
        stopSpeaking();
        updateSettings({ ttsEngine: v });
      }}
    />
    <p class="ui-hint">
      {s.ttsEngine === 'kokoro'
        ? 'ブラウザの中の AI（Kokoro）で自然な英語を作ります。初回だけモデル（約90MB）をダウンロードし、以後はオフラインでも使えます。使えないときは端末の声で読みます'
        : '端末に入っている声（Web Speech）で読みます。ダウンロードはいりません'}
    </p>
  </div>
  {#if s.ttsEngine === 'kokoro'}
    {#if !aiSupported()}
      <div class="ui-item"><span class="ui-hint">この端末・ブラウザでは AI 音声を使えないため、端末の声で読みます</span></div>
    {:else}
      <div class="ui-item col">
        <div class="ui-line"><span>声</span></div>
        <div class="chips" role="radiogroup" aria-label="AI 音声の声">
          {#each AI_VOICES as v}
            <button class="chip press" role="radio" aria-checked={s.ttsVoice === v.id} class:on={s.ttsVoice === v.id} onclick={() => updateSettings({ ttsVoice: v.id })} title={v.sub}>
              <span class="en">{v.label}</span><small>{v.sub.split('、')[0]}</small>
            </button>
          {/each}
        </div>
      </div>
      <div class="ui-item col">
        <div class="ui-line"><span>モデル</span><span class="st" class:ok={tts.status === 'ready' || (cached && tts.status === 'idle')} class:bad={tts.status === 'error'}>{statusText}</span></div>
        {#if tts.status === 'loading'}
          <div class="bar" aria-hidden="true"><span style="transform: scaleX({tts.progress})"></span></div>
        {/if}
        <div class="acts">
          {#if tts.status !== 'ready'}
            <button class="sec press" disabled={tts.status === 'loading'} onclick={() => preloadVoice()}>{tts.status === 'error' ? 'もう一度読み込む' : cached ? '読み込む' : '先にダウンロード（Wi-Fi で）'}</button>
          {/if}
          <button class="pri press" disabled={ttsBusy()} onclick={sample}>試しに聞く</button>
        </div>
      </div>
      <div class="ui-item col">
        <div class="ui-line"><span>計算のしかた</span></div>
        <Segmented options={[{ value: 'auto', label: 'WebGPU を優先' }, { value: 'wasm', label: 'WASM のみ' }]} value={s.ttsDevice} onchange={(v) => updateSettings({ ttsDevice: v })} />
        <p class="ui-hint">音がおかしいとき・動きが重いときは「WASM のみ」にしてください（次に起動したときから）</p>
      </div>
    {/if}
  {/if}
</div>

<style>
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .chip {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 72px;
    padding: 6px 10px;
    border-radius: 12px;
    border: 2px solid var(--line-strong);
    font-weight: 800;
    font-size: 13px;
    color: var(--text);
  }
  .chip small {
    font-size: 10px;
    font-weight: 600;
    color: var(--text3);
  }
  .chip.on {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--on-accent);
  }
  .chip.on small {
    color: inherit;
    opacity: 0.8;
  }
  .st {
    margin-left: auto;
    font-size: 12px;
    font-weight: 700;
    color: var(--text2);
    text-align: right;
  }
  .st.ok {
    color: var(--accent);
  }
  .st.bad {
    color: var(--text);
  }
  .bar {
    height: 6px;
    border-radius: 999px;
    background: var(--fill);
    overflow: hidden;
  }
  .bar > span {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: left;
    transition: transform 0.3s ease-out;
  }
  .acts {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
    flex-wrap: wrap;
  }
  .pri,
  .sec {
    min-height: 42px;
    padding: 0 14px;
    border-radius: 14px;
    font-weight: 800;
    border: var(--frame) solid var(--ink);
  }
  .pri {
    background: var(--accent);
    color: var(--on-accent);
  }
  .pri:disabled,
  .sec:disabled {
    opacity: 0.4;
  }
</style>
