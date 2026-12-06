<script lang="ts">
  // 設定 → 読み上げの声（AI 音声 kokoro / 端末の声、声の種類、計算のしかた、先にダウンロード、試しに聞く）
  import Segmented from './Segmented.svelte';
  import { store, updateSettings } from '../core/store.svelte.ts';
  import { tts, AI_VOICES, aiSupported, preloadVoice, modelFiles, speak, stopSpeaking, ttsBusy, ttsWorking, runDiagnosis, pregen, pregenerateAll, stopPregenerate, storeStats, clearStore, type DiagStep } from '../core/tts.svelte.ts';
  import { activeMode } from '../core/store.svelte.ts';
  import { onMount } from 'svelte';

  const s = $derived(store.settings);
  let cached = $state(false);
  let savedMb = $state(0);
  const refreshCache = () =>
    modelFiles().then((fs) => {
      cached = fs.some((f) => /\.onnx$/.test(f.name));
      savedMb = fs.reduce((n, f) => n + f.size, 0) / 1024 / 1024;
    });
  onMount(() => {
    refreshCache();
  });
  $effect(() => {
    if (tts.status === 'ready') refreshCache();
  });
  // 全部の音声を先に作る（今のモード）
  const mode = $derived(activeMode());
  let saved = $state({ count: 0, bytes: 0 });
  const refreshSaved = () => storeStats().then((x) => (saved = x));
  onMount(() => {
    refreshSaved();
  });
  // 保存の数え直しは終わったときだけ（数千件あると、作るたびに数えると重くなる。作っている間は進み具合で見せる）
  $effect(() => {
    if (!pregen.running) refreshSaved();
  });
  let clearArmed = $state(false);
  function clearAll() {
    if (!clearArmed) {
      clearArmed = true;
      setTimeout(() => (clearArmed = false), 3500);
      return;
    }
    clearArmed = false;
    clearStore().then(refreshSaved);
  }
  // 音声の診断
  let steps = $state<DiagStep[]>([]);
  let diagRunning = $state(false);
  async function diagnose() {
    if (diagRunning) return;
    diagRunning = true;
    steps = [];
    stopSpeaking();
    await runDiagnosis((st) => {
      const i = steps.findIndex((x) => x.id === st.id);
      steps = i >= 0 ? steps.map((x, k) => (k === i ? st : x)) : [...steps, st];
    });
    diagRunning = false;
    refreshCache();
  }
  const statusText = $derived(
    tts.status === 'loading'
      ? `ダウンロード・準備中… ${Math.round(tts.progress * 100)}%`
      : tts.status === 'ready'
        ? `準備できています（${tts.device === 'webgpu' ? 'WebGPU' : 'WASM'}）`
        : tts.status === 'error'
          ? `使えませんでした（端末の声で読みます）${tts.error ? '：' + tts.error : ''}`
          : cached
            ? `この端末に保存済み（${savedMb.toFixed(0)}MB）`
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
              <span class="en">{v.label}</span><small>{v.sub}</small>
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
          <button class="pri press" class:working={ttsWorking()} disabled={ttsWorking()} onclick={sample}>
            {#if ttsWorking()}<span class="spin" aria-hidden="true"></span>{tts.status === 'loading' ? `準備中 ${Math.round(tts.progress * 100)}%` : '作成中…'}{:else}試しに聞く{/if}
          </button>
        </div>
      </div>
      {#if mode.speechTexts}
        <div class="ui-item col">
          <div class="ui-line"><span>全部の音声を先に作る</span><span class="st">{(saved.count + (pregen.running ? pregen.made : 0)).toLocaleString()}件・{saved.bytes < 10 * 1024 * 1024 ? (saved.bytes / 1024 / 1024).toFixed(1) : (saved.bytes / 1024 / 1024).toFixed(0)}MB 保存</span></div>
          <p class="ui-hint">「{mode.title}」の英文をすべて先に作ってこの端末に保存します（クイズ中に待たない・オフラインでも鳴る）。大事な順（総合英語は聞き取り→単語→例文）に作り、途中でやめても作った分は残ります。アプリを開いている間だけ進みます（Wi-Fi・充電中がおすすめ）</p>
          {#if pregen.running || pregen.total}
            <div class="bar" aria-hidden="true"><span style="transform: scaleX({pregen.total ? pregen.done / pregen.total : 0})"></span></div>
            <p class="ui-hint pg">{pregen.message || `${pregen.done.toLocaleString()} / ${pregen.total.toLocaleString()}（新しく作った ${pregen.made.toLocaleString()}${pregen.failed ? `・失敗 ${pregen.failed}` : ''}）`}</p>
          {/if}
          <div class="acts">
            {#if saved.count}<button class="sec press" class:armed={clearArmed} disabled={pregen.running} onclick={clearAll}>{clearArmed ? 'もう一度で消す' : '保存した音声を消す'}</button>{/if}
            {#if pregen.running}
              <button class="sec press" onclick={stopPregenerate}><span class="spin" aria-hidden="true"></span>止める</button>
            {:else}
              <button class="pri press" onclick={() => pregenerateAll(() => mode.speechTexts!())}>{pregen.total && pregen.done < pregen.total ? '続きを作る' : '作り始める'}</button>
            {/if}
          </div>
        </div>
      {/if}
      <div class="ui-item col">
        <div class="ui-line"><span>計算のしかた</span></div>
        <Segmented options={[{ value: 'wasm', label: 'WASM（安定）' }, { value: 'webgpu', label: 'WebGPU を試す' }]} value={s.ttsDevice} onchange={(v) => updateSettings({ ttsDevice: v })} />
        <p class="ui-hint">ふつうは WASM。WebGPU は速いことがありますが、端末によっては無音になります（無音なら自動で WASM に戻します。次に起動したときから）</p>
      </div>
      <div class="ui-item col">
        <div class="ui-line"><span>音声の診断</span><button class="sec press sm" disabled={diagRunning} onclick={diagnose}>{diagRunning ? '確かめています…' : steps.length ? 'もう一度' : '確かめる'}</button></div>
        <p class="ui-hint">聞こえないときに。音を出す → モデルの保存 → 読み込み → 音声を作る → 鳴らす を順に確かめます（ダウンロードしていなければ約90MB）</p>
        {#if steps.length}
          <ol class="diag" aria-live="polite">
            {#each steps as st (st.id)}
              <li class={st.state}>
                <span class="mk" aria-hidden="true">{st.state === 'ok' ? '✓' : st.state === 'ng' ? '×' : st.state === 'run' ? '…' : '・'}</span>
                <span class="dt"><b>{st.label}</b><small>{st.detail}</small></span>
              </li>
            {/each}
          </ol>
        {/if}
      </div>
    {/if}
  {/if}
</div>

<style>
  .sm {
    min-height: 34px;
    padding: 0 12px;
    font-size: 12px;
    margin-left: auto;
  }
  .diag {
    list-style: none;
    margin: 4px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .diag li {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    animation: dIn 0.35s cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  @keyframes dIn {
    from {
      opacity: 0;
      transform: translateY(6px);
    }
  }
  .mk {
    flex: none;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 12px;
    font-weight: 900;
    border: 2px solid var(--line-strong);
    color: var(--text2);
  }
  .ok .mk {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--on-accent);
  }
  .ng .mk {
    border-color: var(--ink);
    background: var(--ink);
    color: var(--bg);
  }
  .run .mk {
    animation: pulse 1s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      transform: scale(0.8);
      opacity: 0.6;
    }
  }
  .dt {
    display: flex;
    flex-direction: column;
    font-size: 13px;
  }
  .dt small {
    white-space: pre-line;
    font-size: 11px;
    color: var(--text2);
    line-height: 1.5;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .pg {
    font-variant-numeric: tabular-nums;
  }
  .spin {
    display: inline-block;
    width: 14px;
    height: 14px;
    margin-right: 6px;
    vertical-align: -2px;
    border-radius: 50%;
    border: 2.5px solid color-mix(in srgb, currentColor 30%, transparent);
    border-top-color: currentColor;
    animation: vsSpin 0.8s linear infinite;
  }
  @keyframes vsSpin {
    to {
      transform: rotate(360deg);
    }
  }
  .sec.armed {
    background: var(--ink);
    color: var(--bg);
  }
  .pri.working {
    opacity: 1;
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
