<script lang="ts">
  // 🔊 英文を読み上げる（AI 音声・アメリカ英語。core/tts.svelte.ts）。AI 音声の準備中は押せない（進み具合を出す）
  import Icon from '../../components/Icon.svelte';
  import { canSpeak, speak, ttsBusy, ttsWorking, tts } from '../../core/tts.svelte.ts';
  import { store } from '../../core/store.svelte.ts';
  let { text, size = 40 }: { text: string; size?: number } = $props();
  let playing = $state(false);
  function play(e: Event) {
    e.stopPropagation();
    playing = true;
    speak(text, () => (playing = false));
  }
</script>

{#if canSpeak() && store.settings.audio}
  <button class="sp press" class:playing class:tts-wait={ttsBusy()} class:tts-gen={playing && ttsWorking() && !ttsBusy()} style:--s="{size}px" style:--tp={tts.progress} disabled={ttsBusy()} onclick={play} aria-label={ttsBusy() ? '音声モデルを準備中' : '読み上げ'}><Icon name="speaker" size={Math.round(size * 0.5)} stroke={2.2} /></button>
{/if}

<style>
  .sp {
    flex: none;
    width: var(--s);
    height: var(--s);
    display: grid;
    place-items: center;
    border-radius: 50%;
    border: 2px solid var(--ink);
    color: var(--text);
    transition: background-color 0.2s, color 0.2s;
  }
  .sp.playing {
    background: var(--ink);
    color: var(--bg);
  }
</style>
