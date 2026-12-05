<script lang="ts">
  import { choiceIndex, isNextKey } from '../core/keys.ts';
  // 共通のクイズ画面。問題文と解説の中身はモード（mode.Prompt / mode.Explain）が描く。
  // 問題の切り替えは「カルーセル」: 次の問題のカードが右に並んでいて、
  // 左スワイプでは指についてきて、自動で進むときも同じ動きで横にめくれる。
  import { onMount, tick } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import QuizCard from './QuizCard.svelte';
  import ReportSheet from '../components/ReportSheet.svelte';
  import { loadReports, saveReports, addReport, type ReportReason } from '../core/reports.ts';
  import { router } from '../core/router.svelte.ts';
  import type { AnswerLog } from '../core/router.svelte.ts';
  import { store, activeMode, modeSettings, timingOf, answeredCount, loadData, recordAnswer, today } from '../core/store.svelte.ts';
  import { buildSession } from '../core/session.ts';
  import type { SessionKind } from '../core/session.ts';
  import type { Question, InteractResult } from '../core/mode.ts';
  import type { ReviewEvent } from '../core/review.ts';
  import { createRng } from '../core/rng.ts';
  import { haptic } from '../core/haptics.ts';
  import { spring, SPRINGS, reducedMotion } from '../core/spring.ts';
  import { bump } from '../core/transitions.ts';
  import { overlay } from '../core/overlay.svelte.ts';
  import PauseOverlay from '../components/PauseOverlay.svelte';
  import { loadSuspend, saveSuspend, clearSuspend } from '../core/suspend.ts';

  let {
    seed,
    kind = 'normal',
    override,
    resume = false,
  }: {
    seed: number;
    kind?: SessionKind;
    /** 中断したクイズの続き（core/suspend.ts） */
    resume?: boolean;
    /** このセッションだけ出題範囲を変える（イメージリンクの章別ミニテストなど。モードの設定に重ねる） */
    override?: Record<string, unknown>;
  } = $props();

  const mode = activeMode();
  const timing = timingOf(mode);
  let qs = $state<Question[]>([]);
  let ready = $state(false);
  let i = $state(0);
  let phase = $state<'ask' | 'reveal'>('ask');
  let chosen = $state<number | null>(null);
  let event = $state<ReviewEvent>(null);
  let held = $state(false);
  let hidden = $state(false);
  let dragging = $state(false);
  /** 報告のシートを開いている */
  let reporting = $state(false);
  let reportedMsg = $state('');
  /** 一時停止ボタン・アプリを離れたときの一時停止（「再開する」を押すまで続く） */
  let stopped = $state(false);
  const paused = $derived(held || hidden || dragging || reporting || stopped || overlay.count > 0);
  /** Interact で答えた問題の正誤 */
  let result = $state<boolean | null>(null);
  // 答えた問題の記録（画面には出さない。表示は marks）
  // svelte-ignore non_reactive_update
  let logs: AnswerLog[] = [];
  /** 各問の結果（ヘッダーの点） */
  let marks = $state<('ok' | 'ng')[]>([]);
  /** 連続正解 */
  let combo = $state(0);

  const q = $derived(qs[i]);

  let bar: HTMLElement | undefined = $state();
  let stage: HTMLElement | undefined = $state();
  let timer: Animation | null = null;
  let done = false;

  onMount(() => {
    (async () => {
      const ms = override ? { ...modeSettings(mode), ...override } : modeSettings(mode);
      await loadData();
      if (override) await mode.load(ms);
      const s = store.settings;
      const sus = resume ? loadSuspend(mode.id) : null;
      if (sus) {
        // 中断したところから（答えた問題はもう記録してあるので、次の問題から）
        logs = sus.logs;
        marks = sus.marks;
        combo = sus.combo;
        i = Math.min(sus.i, sus.qs.length - 1);
        qs = sus.qs;
        ready = true;
        if (qs.length) requestAnimationFrame(startAsk);
        return;
      }
      clearSuspend();
      qs = buildSession({
        mode,
        modeSettings: ms,
        kind,
        count: (kind === 'normal' && mode.sessionCount?.(ms)) || s.count,
        items: store.progress.items,
        review: store.progress.review,
        tags: store.progress.tags,
        answered: answeredCount(store.progress),
        today: today(),
        rng: createRng(seed),
        lastBase: store.progress.lastBase,
      });
      ready = true;
      if (qs.length) requestAnimationFrame(startAsk);
    })();
    const vis = () => {
      hidden = document.visibilityState === 'hidden';
      // アプリを離れたら一時停止のまま（戻っても勝手に再開しない）。続きも保存しておく
      if (hidden && ready && qs.length && !done) {
        stopped = true;
        suspend();
      }
    };
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('keydown', onKey);
    return () => {
      done = true;
      timer?.cancel();
      document.removeEventListener('visibilitychange', vis);
      window.removeEventListener('keydown', onKey);
    };
  });

  // ---- タイマー: WAAPI で細いバーを縮める（コンポジタで動くので JS は毎フレーム動かない） ----
  /** 今のバーの長さ（0〜1） */
  function barScale(): number {
    if (!bar) return 1;
    const m = getComputedStyle(bar).transform;
    if (!m || m === 'none') return 1;
    const a = parseFloat(m.slice(m.indexOf('(') + 1));
    return isFinite(a) ? a : 1;
  }
  function startTimer(sec: number, onEnd: () => void) {
    if (!bar || done) return;
    // バーを一気に満タンに戻さず、今の長さからなめらかに戻してから減らす
    const from = barScale();
    timer?.cancel();
    const refill = reducedMotion() || from > 0.97 ? 0 : 320;
    const total = refill + sec * 1000;
    const kf: Keyframe[] = refill
      ? [
          { transform: `scaleX(${from})`, easing: 'cubic-bezier(.2,.8,.2,1)' },
          { transform: 'scaleX(1)', offset: refill / total, easing: 'linear' },
          { transform: 'scaleX(0)' },
        ]
      : [{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }];
    const anim = bar.animate(kf, { duration: total, fill: 'forwards' });
    anim.onfinish = () => {
      if (timer === anim && !done) onEnd();
    };
    timer = anim;
    if (paused) anim.pause();
  }

  $effect(() => {
    const p = paused; // 先に読んで依存に登録する（timer はリアクティブではない）
    if (!timer) return;
    if (p) timer.pause();
    else if (timer.playState === 'paused') timer.play();
  });

  /** 問題を出す: 制限時間のある問題はタイマーを回し、ない問題（入力・自己採点）はバーを満タンで止める */
  function startAsk() {
    if (!q || done) return;
    if (q.untimed) {
      timer?.cancel();
      timer = null;
      bar?.animate([{ transform: `scaleX(${barScale()})` }, { transform: 'scaleX(1)' }], { duration: reducedMotion() ? 1 : 320, fill: 'forwards', easing: 'cubic-bezier(.2,.8,.2,1)' });
    } else startTimer(timing.answerSec, timeout);
  }

  let dots: HTMLElement[] = $state([]);
  function answer(k: number | null) {
    if (phase !== 'ask' || !q || sliding || q.interactive) return;
    settle(k === q.answer, k);
  }
  /** Interact（並べ替え・入力・自己採点）からの回答 */
  function interact(r: InteractResult) {
    if (phase !== 'ask' || !q || sliding) return;
    settle(r.ok, null, r);
  }
  function settle(correct: boolean, k: number | null, r?: InteractResult) {
    if (!q) return;
    chosen = k;
    result = r ? r.ok : null;
    phase = 'reveal';
    event = recordAnswer(q.key, q.base, correct, q.tags, r?.conf);
    logs.push(r ? { q, chosen: null, review: event, ok: r.ok, given: r.given } : { q, chosen: k, review: event });
    marks[i] = correct ? 'ok' : 'ng';
    combo = correct ? combo + 1 : 0;
    suspend();
    haptic(correct ? 'success' : 'error');
    tick().then(() => dots[i] && bump(dots[i], 1.6));
    startTimer(q.advanceSec ?? (correct ? timing.advanceOkSec : timing.advanceNgSec), next);
  }

  // ---- キーボード: 1〜4 で選ぶ、Enter で次へ（入力欄の中では使わない） ----
  function onKey(e: KeyboardEvent) {
    if (e.defaultPrevented || reporting || overlay.count > 0 || e.metaKey || e.ctrlKey || e.altKey || !q) return;
    {
      const t = e.target as HTMLElement | null;
      const inField = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');
      if (!inField && (e.code === 'KeyP' || e.key === 'p' || e.key === 'P')) {
        e.preventDefault();
        stopped ? unpause() : pause();
        return;
      }
      if (stopped) {
        if (!inField && isNextKey(e, store.settings)) {
          e.preventDefault();
          unpause();
        }
        return;
      }
    }
    const el = e.target as HTMLElement | null;
    const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
    const k = typing ? -1 : choiceIndex(e, store.settings);
    if (phase === 'ask' && !q.interactive && k >= 0) {
      if (k < q.choices.length) {
        e.preventDefault();
        answer(k);
      }
    } else if (phase === 'reveal' && !typing && isNextKey(e, store.settings) && !e.repeat) {
      e.preventDefault();
      next();
    } else if (e.key === 'Escape' && !typing) close();
  }

  // ---- 報告 ----
  function report(reason: ReportReason, comment: string) {
    if (!q) return;
    saveReports(mode.id, addReport(loadReports(mode.id), { key: q.key, reason, comment: comment || undefined, at: new Date().toISOString() }));
    reporting = false;
    haptic('success');
    reportedMsg = '報告しました';
    setTimeout(() => (reportedMsg = ''), 2200);
  }

  function timeout() {
    answer(null);
  }

  function next() {
    advance(0, 0);
  }

  // ---- カルーセル ----
  const GAP = 24;
  /** 次の問題のカードも並べる（スワイプ中・めくる途中） */
  let peek = $state(false);
  let sliding = false;
  /** めくっている途中（入ってくるカードもタップできるようにする） */
  let incoming = $state(false);
  /** めくっている途中に、入ってくるカードで選んだ選択肢（めくり終わったらすぐ回答にする） */
  let pendingChoice: number | null = null;
  const shown = $derived(!qs.length ? [] : peek && i + 1 < qs.length ? [i, i + 1] : [i]);
  const els = new Map<number, HTMLElement>();
  const width = () => (stage?.clientWidth ?? window.innerWidth) + GAP;

  function cardRef(node: HTMLElement, idx: number) {
    els.set(idx, node);
    // 次のカードは右に控えておく
    if (idx !== i) node.style.transform = `translate3d(${width() + offset}px,0,0)`;
    return {
      destroy() {
        if (els.get(idx) === node) els.delete(idx);
      },
    };
  }

  /** 今のカードの横位置（px）。次のカードはその右に並ぶ */
  let offset = 0;
  function setOffset(off: number) {
    offset = off;
    const c = els.get(i), n = els.get(i + 1);
    if (c) c.style.transform = off ? `translate3d(${off}px,0,0)` : '';
    if (n) n.style.transform = `translate3d(${width() + off}px,0,0)`;
  }

  /** from → to へ、2枚そろってスプリングで動かす。velocity は px/秒（to に向かう向きが正） */
  async function slide(from: number, to: number, velocity: number) {
    const c = els.get(i), n = els.get(i + 1);
    const w = width();
    const dist = Math.abs(to - from) || 1;
    const s = spring({ ...SPRINGS.nav, velocity: Math.max(0, velocity) / dist });
    const o = { duration: reducedMotion() ? 1 : s.duration, easing: s.easing };
    const anims: Animation[] = [];
    if (c) anims.push(c.animate([{ transform: `translate3d(${from}px,0,0)` }, { transform: `translate3d(${to}px,0,0)` }], o));
    if (n) anims.push(n.animate([{ transform: `translate3d(${w + from}px,0,0)` }, { transform: `translate3d(${w + to}px,0,0)` }], o));
    setOffset(to);
    await Promise.all(anims.map((a) => a.finished.catch(() => {})));
    anims.forEach((a) => a.cancel());
  }

  /** 次の問題へめくる。from は今のカードの位置、velocity は左向きの速さ（px/秒） */
  async function advance(from: number, velocity: number) {
    if (sliding || done) return;
    sliding = true;
    timer?.pause();
    if (i + 1 >= qs.length) {
      // 最後の問題: 結果画面が右から重なってくる
      done = true;
      timer?.cancel();
      if (from) await slide(from, 0, 0);
      clearSuspend();
      router.replace({ name: 'result', params: { logs, kind, marks: [...marks], override } });
      return;
    }
    peek = true;
    pendingChoice = null;
    await tick();
    setOffset(from);
    incoming = true;
    await slide(from, -width(), velocity);
    incoming = false;
    // めくり終わったら、右にあったカードを今の問題にする（同じ要素のまま。差し替えのちらつきなし）
    i++;
    chosen = null;
    result = null;
    event = null;
    phase = 'ask';
    peek = false;
    await tick();
    offset = 0;
    const c = els.get(i);
    if (c) c.style.transform = '';
    sliding = false;
    if (pendingChoice !== null && q && !q.interactive) {
      const k = pendingChoice;
      pendingChoice = null;
      answer(k);
    } else startAsk();
  }

  // ---- タッチ: 長押しで一時停止 / 解説中に左スワイプで次へ ----
  let holdTimer = 0;
  let suppressClick = false;
  let lastTouch = 0;
  let x0 = 0, y0 = 0;
  let axis: 'x' | 'y' | null = null;
  let hist: { t: number; x: number }[] = [];

  function suppress() {
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 350);
  }
  /** マウスのボタンを押している間（パソコンでもドラッグで「スワイプ」できる） */
  let mouseDown = false;
  function touchStart(e: TouchEvent | MouseEvent) {
    if (e.type === 'touchstart') lastTouch = Date.now();
    else if (Date.now() - lastTouch < 800) return; // タッチ後の互換マウスイベントは無視
    const pt = 'touches' in e ? e.touches[0] : e;
    x0 = pt.clientX;
    y0 = pt.clientY;
    axis = null;
    hist = [{ t: e.timeStamp, x: x0 }];
    clearTimeout(holdTimer);
    if (e.type === 'mousedown') {
      // マウスでは長押しの一時停止をしない（ゆっくりクリックしても選択が消えないように。一時停止はボタンか P キー）
      mouseDown = (e as MouseEvent).button === 0;
      return;
    }
    // 長押しで一時停止（普通のタップを長押しと取り違えないよう、少し長めに）
    holdTimer = window.setTimeout(() => {
      held = true;
      haptic('light');
    }, 450);
  }
  function touchMove(e: TouchEvent | MouseEvent) {
    if (e.type === 'mousemove') {
      if (!mouseDown || Date.now() - lastTouch < 800) return;
      if (!((e as MouseEvent).buttons & 1)) return void touchEnd(new Event('mouseup'));
    }
    const pt = 'touches' in e ? e.touches[0] : e;
    const dx = pt.clientX - x0, dy = pt.clientY - y0;
    if (!axis && Math.hypot(dx, dy) > 10) {
      axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
      // 指が動いたら長押しではない（スクロール中に一時停止しない）
      if (!held) clearTimeout(holdTimer);
      if (axis === 'x' && phase === 'reveal' && !sliding) {
        clearTimeout(holdTimer);
        held = false;
        dragging = true;
        peek = true; // 次の問題を右に並べる
      }
    }
    if (!dragging) return;
    hist.push({ t: e.timeStamp, x: pt.clientX });
    if (hist.length > 6) hist.shift();
    // 左へは指にぴったりついてくる。右へは少しだけ（戻れないことを示すゴムのような抵抗）
    setOffset(dx < 0 ? dx : dx * 0.18);
  }
  async function touchEnd(e: Event) {
    if (e.type !== 'touchend' && e.type !== 'touchcancel' && Date.now() - lastTouch < 800) return;
    if (e.type === 'mouseup' || e.type === 'mouseleave') {
      if (!mouseDown) return;
      mouseDown = false;
    }
    clearTimeout(holdTimer);
    if (dragging) {
      const a = hist[0], b = hist[hist.length - 1];
      const vx = (b.x - a.x) / Math.max(1, b.t - a.t); // px/ms（左が負）
      const off = offset;
      const commit = e.type !== 'touchcancel' && (off < -70 || (vx < -0.35 && off < -16));
      dragging = false;
      suppress();
      if (commit && phase === 'reveal') {
        haptic('light');
        advance(off, -vx * 1000);
      } else {
        sliding = true;
        await slide(off, 0, vx > 0 ? vx * 1000 : 0);
        peek = false;
        sliding = false;
      }
      return;
    }
    if (held) {
      held = false;
      // 長押しを離したときのタップは選択にしない
      suppress();
    }
  }
  function choose(k: number, idx: number) {
    if (suppressClick) return;
    if (idx === i) answer(k);
    else if (idx === i + 1 && sliding) {
      pendingChoice = k;
      haptic('light');
    }
  }

  /** 続きを保存する（次に出す問題 = 答えた数） */
  function suspend() {
    if (!qs.length || logs.length >= qs.length) return;
    saveSuspend({ v: 1, modeId: mode.id, kind, seed, override, qs: $state.snapshot(qs) as Question[], i: logs.length, logs: $state.snapshot(logs) as AnswerLog[], marks: [...marks], combo, savedAt: Date.now() });
  }
  function pause() {
    if (!qs.length || done) return;
    stopped = true;
    haptic('light');
    suspend();
  }
  function unpause() {
    stopped = false;
    haptic('light');
  }
  /** 中断してホームへ（続きはホームの「中断したクイズを再開」から） */
  function close() {
    if (!done && qs.length) suspend();
    done = true;
    timer?.cancel();
    router.pop();
  }

  /** 連続正解のバッジ: 数が増えるたびに弾む */
  function comboFx(node: HTMLElement) {
    if (reducedMotion()) return;
    const s = spring(SPRINGS.pop);
    node.animate([{ transform: 'scale(0.5)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: s.duration, easing: s.easing });
  }

  const useDots = $derived(qs.length > 0 && qs.length <= 20);
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="quiz"
  class:paused
  role="application"
  ontouchstart={touchStart}
  ontouchmove={touchMove}
  ontouchend={touchEnd}
  ontouchcancel={touchEnd}
  onmousedown={touchStart}
  onmousemove={touchMove}
  onmouseup={touchEnd}
  onmouseleave={touchEnd}
>
  <header>
    <span class="lefts">
      <button class="close press" onclick={close} aria-label="中断して閉じる（続きはホームから）" title="中断して閉じる（Esc）"><Icon name="close" size={22} /></button>
      <button class="pz press" onclick={pause} aria-label="一時停止" title="一時停止（P）"><Icon name="pause" size={20} stroke={2.6} /></button>
    </span>
    <span class="count en" aria-label="{i + 1} / {qs.length}">
      {#if useDots}
        <span class="dots">
          {#each qs as _, k}
            <span bind:this={dots[k]} class="dot {marks[k] ?? ''}" class:cur={k === i && !marks[k]}></span>
          {/each}
        </span>
      {:else if qs.length}{i + 1}<span class="of">&ensp;/&ensp;{qs.length}</span>{/if}
    </span>
    <span class="fmt">
      {#if kind === 'review'}<span class="rv">復習</span>{/if}{q ? q.patternLabel : ''}
      {#if mode.reportable && q}<button class="flag press" onclick={() => (reporting = true)} aria-label="この問題を報告"><Icon name="flag" size={17} /></button>{/if}
    </span>
  </header>
  <div class="track" class:reveal={phase === 'reveal'}>
    <div class="bar" bind:this={bar}></div>
  </div>
  <div class="sub-row">
    {#if combo >= 2}
      {#key combo}<span class="combo" use:comboFx><b class="en">{combo}</b>連続正解</span>{/key}
    {/if}
    <span class="pause-note" aria-live="polite"><Icon name="pause" size={14} stroke={2.4} />一時停止中</span>
    <!-- 次へ: タッチ端末は「スワイプで次へ」（押しても進む）、パソコンは「次へ」ボタン（Enter / →） -->
    <button class="swipe-hint" class:show={phase === 'reveal' && !paused && !reportedMsg} tabindex={phase === 'reveal' ? 0 : -1} onclick={() => phase === 'reveal' && next()} onmousedown={(e) => e.stopPropagation()}>
      <span class="sh-touch"><Icon name="back" size={14} stroke={2.4} />スワイプで次へ</span>
      <span class="sh-fine">次へ<kbd>Enter</kbd><span class="sh-arrow"><Icon name="chevron" size={14} stroke={2.6} /></span></span>
    </button>
    <span class="reported" class:show={!!reportedMsg} aria-live="polite">{reportedMsg}</span>
  </div>

  <div class="stage" bind:this={stage}>
    {#if ready && !qs.length}
      <!-- 範囲が空のときの案内（問題エリアの中だけに出す。✕ を塞がない） -->
      <div class="empty">
        {#if kind === 'review'}
          <p>復習リストは空です。</p>
          <p class="sub">まちがえた問題が自動で入ります。</p>
        {:else if mode.emptyHint}
          {@const h = mode.emptyHint()}
          <p>{h.text}</p>
          <p class="sub">{h.sub}</p>
          <button class="btn press" onclick={() => router.replace(h.action.route)}>{h.action.label}</button>
        {:else}
          <p>出題できる問題がありません。</p>
          <p class="sub">設定で出題範囲や出題形式を確認してください。</p>
          <button class="btn press" onclick={() => router.push({ name: 'settings' })}>設定を開く</button>
        {/if}
      </div>
    {/if}

    {#each shown as idx (idx)}
      <div class="card" class:peek={idx !== i} use:cardRef={idx} inert={idx !== i && !incoming}>
        <QuizCard
          {mode}
          q={qs[idx]}
          phase={idx === i ? phase : 'ask'}
          chosen={idx === i ? chosen : null}
          event={idx === i ? event : null}
          result={idx === i ? result : null}
          oninteract={interact}
          reviewEntry={store.progress.review[qs[idx].key]}
          reviewGoal={store.settings.reviewGoal}
          onchoose={(k) => choose(k, idx)}
        />
      </div>
    {/each}
  </div>
  {#if stopped && ready && qs.length}
    <PauseOverlay progress="{marks.filter(Boolean).length} / {qs.length} 問" onresume={unpause} onsuspend={close} />
  {/if}
  {#if reporting && q}
    <ReportSheet id={q.key} onsend={report} onclose={() => (reporting = false)} />
  {/if}
</div>

<style>
  .quiz {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    padding: var(--pad-top) 0 0;
    background: var(--bg);
  }
  header {
    flex: none;
    height: 44px;
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    padding: 0 var(--pad-x-r) 0 calc(var(--pad-x) - 10px);
  }
  .lefts {
    display: flex;
    align-items: center;
  }
  .pz {
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    border-radius: 22px;
    color: var(--text);
  }
  .close {
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    color: var(--text2);
    border-radius: 22px;
  }
  .count {
    font-weight: 800;
    font-size: 16px;
    font-variant-numeric: tabular-nums;
  }
  .of {
    color: var(--text3);
    font-weight: 600;
  }
  /* 進み具合の点: 正解 = 青、不正解 = 黒、今の問題 = 横長 */
  .dots {
    display: flex;
    align-items: center;
    gap: 5px;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 4px;
    background: var(--fill-strong);
    transition: width 0.35s var(--ease-card, ease-out), background-color 0.25s;
  }
  .dot.cur {
    width: 18px;
    background: var(--text3);
  }
  .dot.ok {
    background: var(--accent);
  }
  .dot.ng {
    background: var(--ink);
  }
  .fmt {
    justify-self: end;
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    font-weight: 600;
    color: var(--text3);
  }
  .rv {
    padding: 1px 7px;
    border-radius: 999px;
    border: 1.5px solid var(--ink);
    color: var(--text);
    font-weight: 700;
  }
  .track {
    flex: none;
    height: 4px;
    margin: 6px var(--pad-x-r) 0 var(--pad-x);
    border-radius: 2px;
    background: var(--fill);
    overflow: hidden;
  }
  .bar {
    height: 100%;
    background: var(--text3);
    transform-origin: left center;
    border-radius: 2px;
    transition: opacity 0.2s, background-color 0.35s;
  }
  .track.reveal .bar {
    background: var(--accent);
  }
  .paused .bar {
    opacity: 0.35;
  }
  .sub-row {
    position: relative;
    z-index: 2;
    flex: none;
    height: 22px;
    margin: 5px var(--pad-x-r) 0 var(--pad-x);
    font-size: 12px;
    font-weight: 600;
    color: var(--text3);
  }
  .combo {
    position: absolute;
    left: 0;
    top: 0;
    display: flex;
    align-items: center;
    gap: 3px;
    /* 行の高さ（22px）に収める。はみ出すと下の問題のカードに隠れて下が欠ける */
    height: 22px;
    line-height: 1;
    padding: 0 9px 0 8px;
    border-radius: 999px;
    background: var(--accent);
    color: var(--on-accent);
    font-size: 11px;
    font-weight: 700;
    transform-origin: left center;
  }
  .combo b {
    font-size: 14px;
    font-weight: 800;
  }
  .pause-note,
  .swipe-hint {
    position: absolute;
    top: 2px;
    display: flex;
    align-items: center;
    gap: 3px;
    opacity: 0;
    transform: translateY(-3px);
    transition: opacity 0.25s, transform 0.25s;
    pointer-events: none;
  }
  .pause-note {
    left: 50%;
    translate: -50% 0;
    color: var(--text2);
  }
  .paused .pause-note,
  .swipe-hint.show {
    opacity: 1;
    transform: none;
  }
  .swipe-hint {
    right: 0;
    font: inherit;
    color: inherit;
  }
  .swipe-hint.show {
    pointer-events: auto;
  }
  .sh-touch,
  .sh-fine {
    display: flex;
    align-items: center;
    gap: 3px;
  }
  .sh-fine {
    display: none;
  }
  kbd {
    font: 700 10px/1 var(--font-en);
    padding: 2px 5px;
    border-radius: 5px;
    border: 1.5px solid var(--line-strong);
    color: var(--text2);
  }
  /* パソコン（マウス・トラックパッド）: 押せる「次へ」ボタンにする */
  @media (hover: hover) and (pointer: fine) {
    .sh-touch {
      display: none;
    }
    .sh-fine {
      display: flex;
      gap: 6px;
    }
    .swipe-hint {
      top: -6px;
      padding: 5px 8px 5px 12px;
      border-radius: 999px;
      border: 2px solid var(--ink);
      color: var(--text);
      font-weight: 800;
      transition: opacity 0.25s, transform 0.25s, background-color 0.15s;
    }
    .swipe-hint:hover {
      background: var(--ink);
      color: var(--bg);
    }
    .swipe-hint:hover kbd {
      color: inherit;
      border-color: currentColor;
    }
    .sh-arrow {
      display: grid;
      transition: transform 0.25s var(--ease-pop, ease-out);
    }
    .swipe-hint:hover .sh-arrow {
      transform: translateX(3px);
    }
  }
  .reported {
    position: absolute;
    right: 0;
    top: 2px;
    color: var(--accent);
    opacity: 0;
    transition: opacity 0.25s;
  }
  .reported.show {
    opacity: 1;
  }
  .flag {
    width: 36px;
    height: 36px;
    margin: -6px -10px -6px 0;
    display: grid;
    place-items: center;
    border-radius: 18px;
    color: var(--text3);
  }

  .stage {
    flex: 1;
    display: grid;
    min-height: 0;
    position: relative;
    overflow: hidden;
  }
  .card {
    grid-area: 1 / 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
    padding: 0 var(--pad-x-r) var(--pad-bottom) var(--pad-x);
    background: var(--bg);
    will-change: transform;
  }
  /* 横向き（iPad・パソコン・横にしたスマホ）: 問題・解説を左、選択肢を右に並べる */
  @media (orientation: landscape) and (min-width: 640px) {
    header {
      padding-left: calc(var(--pad-x-wide) - 10px);
      padding-right: var(--pad-x-wide-r);
    }
    .card {
      flex-direction: row;
      align-items: stretch;
      gap: clamp(20px, 3.2vw, 44px);
      padding-left: var(--pad-x-wide);
      padding-right: var(--pad-x-wide-r);
    }
    .card > :global(.upper) {
      flex: 1 1 0;
      min-width: 0;
      margin-bottom: 0;
    }
    .card > :global(.choices) {
      flex: 0 0 min(46%, 500px);
      align-self: center;
      max-height: 100%;
      overflow-y: auto;
      padding: 4px 2px;
    }
    .card > :global(.interact) {
      flex: 1;
    }
    .track,
    .sub-row {
      margin-left: var(--pad-x-wide);
      margin-right: var(--pad-x-wide-r);
    }
  }
  /* 横にしたスマホ: 選択肢を詰める */
  @media (orientation: landscape) and (max-height: 520px) {
    .card > :global(.choices) {
      gap: 6px;
    }
    .card > :global(.choices button) {
      min-height: 44px;
      padding-top: 6px;
      padding-bottom: 6px;
    }
    /* まちがえた選択肢は上に「あなたの答え」を置くので、上をあけたまま（重ならない） */
    .card > :global(.choices button.wrong) {
      padding-top: 20px;
    }
  }

  .empty {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 0 32px;
    text-align: center;
    z-index: 1;
  }
  .empty .sub {
    color: var(--text2);
    font-size: 14px;
  }
  .btn {
    margin-top: 16px;
    padding: 12px 22px;
    border-radius: 999px;
    background: var(--accent);
    color: var(--on-accent);
    font-weight: 700;
  }
</style>
