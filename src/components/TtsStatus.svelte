<script lang="ts">
  // AI 音声の作業中の知らせ: 画面のいちばん上に細い線（ほかのボタン・文字に重ならない）。
  // ダウンロード・準備中は進み具合、音声を作っている間は流れる線。押したボタンにも回る弧が出る
  import { tts } from '../core/tts.svelte.ts';
  import { store } from '../core/store.svelte.ts';

  let { force = false }: { force?: boolean } = $props();
  const loading = $derived(tts.status === 'loading' && (tts.waiting || force));
  const generating = $derived(tts.waiting && tts.status === 'ready');
  const show = $derived(store.settings.ttsEngine === 'kokoro' && (loading || generating));
</script>

{#if show}
  <div class="tl" class:ind={!loading} role="progressbar" aria-label={loading ? `音声モデルを準備中 ${Math.round(tts.progress * 100)}%` : '音声を作成中'} aria-valuenow={loading ? Math.round(tts.progress * 100) : undefined}>
    <span style:transform={loading ? `scaleX(${Math.max(0.03, tts.progress)})` : undefined}></span>
  </div>
{/if}

<style>
  .tl {
    position: fixed;
    left: 0;
    right: 0;
    top: env(safe-area-inset-top, 0px);
    height: 3px;
    z-index: 900;
    overflow: hidden;
    pointer-events: none;
    background: color-mix(in srgb, var(--accent) 15%, transparent);
    animation: tlIn 0.3s ease-out;
  }
  @keyframes tlIn {
    from {
      opacity: 0;
    }
  }
  .tl > span {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: left;
    transition: transform 0.3s ease-out;
  }
  /* 作っている間: 短い線が左から右へ流れる */
  .tl.ind > span {
    width: 35%;
    animation: flow 1.1s cubic-bezier(0.4, 0, 0.2, 1) infinite;
  }
  @keyframes flow {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(290%);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .tl.ind > span {
      animation: none;
      width: 100%;
      opacity: 0.6;
    }
  }
</style>
