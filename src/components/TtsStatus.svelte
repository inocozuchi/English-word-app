<script lang="ts">
  // AI 音声の準備の知らせ（画面の下に小さく）。読み上げを待っている間と、設定から先にダウンロードしている間だけ出す。
  // 準備ができたら静かに消える。失敗したら「端末の声で読みます」と少しのあいだ出す
  import { tts } from '../core/tts.svelte.ts';
  import { store } from '../core/store.svelte.ts';

  let { force = false }: { force?: boolean } = $props();
  let failShown = $state(false);
  let lastStatus = '';
  $effect(() => {
    const s = tts.status;
    if (s === 'error' && lastStatus === 'loading') {
      failShown = true;
      setTimeout(() => (failShown = false), 4000);
    }
    lastStatus = s;
  });
  // 音声を作っているのが 0.8 秒より長いときだけ「作成中」を出す（すぐ鳴るときはちらつかせない）
  let genLong = $state(false);
  $effect(() => {
    if (tts.waiting && tts.status === 'ready') {
      const t = setTimeout(() => (genLong = true), 800);
      return () => clearTimeout(t);
    }
    genLong = false;
  });
  const generating = $derived(genLong && tts.waiting && tts.status === 'ready');
  const show = $derived(store.settings.ttsEngine === 'kokoro' && ((tts.status === 'loading' && (tts.waiting || force)) || failShown || generating));
</script>

{#if show}
  <div class="ts" role="status" aria-live="polite">
    {#if failShown}
      <span>AI 音声を使えないため、端末の声で読みます</span>
    {:else if generating}
      <span class="spin" aria-hidden="true"></span>
      <span>音声を作成中…</span>
    {:else}
      <span class="ring" style:--tp={tts.progress} aria-hidden="true"></span>
      <span>音声モデルをダウンロード・準備中… <b class="en">{Math.round(tts.progress * 100)}%</b></span>
    {/if}
  </div>
{/if}

<style>
  .ts {
    position: fixed;
    left: 50%;
    bottom: calc(var(--pad-bottom) + 6px);
    translate: -50% 0;
    z-index: 900;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 14px 8px 10px;
    border-radius: 999px;
    border: 2px solid var(--ink);
    background: var(--bg);
    color: var(--text);
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;
    pointer-events: none;
    animation: tsIn 0.4s cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  @keyframes tsIn {
    from {
      opacity: 0;
      transform: translateY(10px);
    }
  }
  .ring {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: conic-gradient(var(--accent) calc(var(--tp, 0) * 360deg), var(--fill) 0);
  }
  .spin {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    border: 2.5px solid var(--fill);
    border-top-color: var(--accent);
    animation: spin 0.9s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .spin {
      animation: none;
    }
    .ts {
      animation: none;
    }
  }
</style>
