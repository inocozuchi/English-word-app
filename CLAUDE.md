# EIGO LOOP（英語ループ・PWA）

iPhone 向けの英語クイズ PWA。個人利用。大学生が通学中に「片手で・負担なく」回せることを最優先する。
複数のクイズ「モード」を設定で切り替える。今あるモード: **語源英単語**（etymology）/ **音声変化（聞こえ方）**（sound）/ **会話チャンク**（chunks）/ **イメージリンク**（imagelink）/ **イメージリンク 反射**（imagelink-reflex）/ **総合英語・留学準備**（comprehensive）/ **自由英単語**（custom）。

## コマンド

- `npm run dev` — データ変換（語源・音声変化・会話チャンク）→ 開発サーバー
- `npm run build` — データ変換 → `dist/` に静的ファイル出力（Service Worker も生成）
- `npm run preview` — ビルド結果の確認
- `npm test` — 単体テスト（Vitest。出題ロジック・間隔反復・保存形式の移行・音声変化の①〜⑨・マーキング・会話チャンクの①〜④と段階解放・語の成り立ち（接頭辞・語根・接尾辞）・イメージリンクの採点・出題方法・全10,695問のスモークテスト・自由英単語・読み上げ（AI 音声の読み込み・覚えておく・失敗したらやり直す）・音声／文字入力の出し分け・反射版のタイマー・再出題・反射の判定・総合英語の教材検証・採点の正規化・キュー・日程・保存と再開・診断の集計・カナ解析・日付・例文の強調）
- `npm run e2e` — 実際にアプリを操作する総合テスト（要 `npm run build`。クイズの流れ・時間切れ・スワイプで次へ・復習リスト・検索・スワイプバック・設定・バックアップ・モード切替・音声変化・会話チャンク・イメージリンク・反射版・総合英語（学習・再開・二重記録なし・答えの非表示・音声なし・辞典・診断・レポート）・自由英単語・AI 音声が読み込めないときの知らせ・音声と文字入力の設定・横画面（iPad・スマホ横・パソコン）・パソコンの操作（次へボタン・ドラッグ・Esc で戻る）・旧データの移行・オフライン）
- `npm run check` — svelte-check による型チェック
- `npm run test:firebase` — 同期の試験（Firestore エミュレーター・要 Java・要 `npm run build`。初回は `cd tests/firebase && npm i`）
- `npm run validate:comprehensive` — 総合英語の教材の検証（manifest のハッシュと件数・6つの Schema・参照の整合性。`npm run data` でも実行し、エラーならビルドを止める）
- `npm run validate:imagelink` — イメージリンク（完全版・反射版）の問題データの整合性チェック（各 `validate.py`。`npm test` のスモークテストでも実行）
- `npm run icons` — `scripts/icon.svg` からアイコン PNG と起動画面（端末サイズ×ライト/ダーク）を生成（Playwright）。
  起動画面の `<link>` は `scripts/splash-tags.html` に出力されるので、端末を追加したら index.html に貼り直す
- `npm run shots` — iPhone 15 サイズのスクリーンショットを `screenshots/` に保存（要 `npm run build`。`node scripts/screenshot.mjs light|dark` で片方だけ）

`icons` / `shots` は Playwright（Chromium）を使う。グローバルに無ければ `npm i -D playwright && npx playwright install chromium`。

デプロイ: GitHub Pages（https://inocozuchi.github.io/English-word-app/）。`npm run build` のあと **`node scripts/deploy.mjs`**（`dist/` の中身を `gh-pages` ブランチに置いて push。`.nojekyll` を含める）。
**前の版の `assets/` を残す**（前の sw.js に載っているファイルだけ）。消すと、新しい版が出た瞬間にまだ動いている前の版の画面が AI 音声の部品などを読めず、iPhone で「Importing a module script failed」になる（実際に起きた）。
ほかの静的ホスティング（Cloudflare Pages など）でも `dist/` を置くだけで動く。
`base: './'` なのでサブパスでも動く。

## データ

`data/` の JSON はマスター。**編集しない。** ビルド時（`npm run data`）に変換し、`src/generated/`（git 管理外）に出力する。
モードのデータは別チャンクで、そのモードを使うときに読み込む（オフライン用に Service Worker はすべてプリキャッシュ）。

### 語源英単語（etymology）

- `data/etymology_words.json`
  構成: chapters（章）/ roots（語源: meaning, memo, intro, words, phrases, chapter）/ words（word, kana, breakdown, core, defs, examples, derivatives, alsoIn）/ groups。
- `scripts/build-data.ts` がビルド時に `src/generated/words.json`（git 管理外）へ変換する。
  - 同じ単語が複数の語源に載っている場合は1語にまとめ、`roots` に全語源IDを持つ（先頭が主たる語源）。
  - kana は `^` で囲んだ部分が強く読む部分。`parseKana` で `{label, parts}` に分解済み（parts の奇数番目が強勢）。
  - schema / corrections / sources など学習に不要な項目は落とす。
  - breakdown の各パーツに **接頭辞・語根・接尾辞・つなぎ**（`kind`）を付ける（`modes/etymology/morph.ts` の `classify`。tests/morph.test.ts）:
    その語源の綴りに合うパーツ＝語根（語源が接頭辞の章・de/ex などの接頭辞なら、その次）、語根より前＝接頭辞（よく知られた接頭辞・「=ex」の注記・接頭辞らしい意味でなければ2つ目の語根）、
    語根より後＝接尾辞（よく知られた接尾辞・意味が空・接尾辞らしい意味）、間の意味のない1文字＝つなぎ。接尾辞の意味が空なら働き（名詞化・〜できる など、`added`）を補い、
    パーツに書かれていない語末の接尾辞も足す。データ（マスター）は編集しない。
- 表示（`components/Morph.svelte` / `ColorWord.svelte` / `Related.svelte`）: 綴りを色分け（接頭辞＝青・語根＝黄・接尾辞＝緑。意味のある色の例外、`--m-*`）、
  パーツを色の箱で並べ、意味をつないでコアイメージへ（中に ＋ 回る → 巻き込む。補った働きは式に入れない）、同じ語根を持つ関連語。
  単語の詳細（辞書）とクイズの解説（箱が1つずつ組み上がる・関連語は1行）に出す。
- groups（語源ではない単語グループ）は単語帳の「その他」にのみ表示し、出題しない。
- note に「語源的には〜系」「別系統」とある掲載は「覚え方として併記されているだけ」の参考語（`Word.refIn` / `Root.refs`）。
  例: cur の cure・curious・secure（本来は cure＝cura 系）、dom の kingdom、loc の lock。
  主たる語源は参考でない掲載を優先し、語源クイズの解説には出さない。単語ツリーでは点線で区別する。

### 音声変化（sound）

- `data/sound_changes.json` → `scripts/build-sound.ts` → `src/generated/sound.json`（各フレーズの `rules`・`mora` を前計算し、不整合を警告）。
- ルール6種: link（連結）/ elide（脱落）/ assim（同化）/ flap（Flap T）/ contraction（短縮形）/ hdrop（h消え）。色は `rules[].color`
  （`modes/sound/rules.css` の `--rule-<id>`。ダークモードでは白と混ぜて明るくする）。
- `items[]`（英文・marks・plain・kana・decoys・changes）と、出題パターン別の `contractions` / `assimilations` / `tFate` / `compounds` / `symptoms` / `concepts`。
- `quiz: false` は出題しない。`source: supplement`（補足例）は設定で外せる（初期は含める）。`level` は items だけにある（compounds は 3、ほかは 1 扱い）。
- データ側の既知の揺れ（アプリで吸収）: sc-028 は text が「hat you」で span「hate you」が見つからない（強調を省く）。
  同じ span に2ルール（sc-003 gotta: flap+contraction、sc-060 about her: hdrop+flap）→ ③ では同じ span の別ルールを誤答にしない。

### イメージリンク（imagelink）

- **例外: `public/data/imagelink/` にそのまま置く静的アセット**（ビルドで変換しない。編集しない）。README.md に仕様。
  `index.json`（部・章）/ `questions/part1〜4.json`（10,695問。part2 は約3MB）/ `figures/*.svg`（`<img src>` で表示）/ `validate.py`。
- 起動時には読まない。出題範囲（部・章の絞り込み）に要る部の JSON だけを `fetch` し、メモリにキャッシュ（`modes/imagelink/state.svelte.ts`）。
  復習リストにある問題の部も読む。オフラインは SW のプリキャッシュから（README.md と validate.py はキャッシュしない）。
- 保存キーは `c<章>:<問題ID>`（記録だけで章ごとの達成度を数えられる）。
- type ごとの画面: 4択（en2ja / ja2en / en2point / table / cloze / fig_caption / core_image / 文字の prep_icon。distractors から重複なく3つ）、
  図の 2×2（fig_choose / 図を選ぶ prep_icon）、並べ替え（order。大文字小文字と文末 .?! を無視）、英作文（translate。自己採点）、
  練習問題（exercise。short は自動採点で空白・大文字小文字・句読点・（ ）の補足を無視、self は自己採点）、カード（flashcard）。
  自己採点は「違った／あやしい／合っていた」（あやしい = 正解扱いで自信なし `ItemState.conf = 'low'`）、カードは「もう一度／覚えた」。
- 出題方法（設定）: 復習（間隔反復）/ 章別ミニテスト（10問）/ 部別・総合（10・20・50問）/ 苦手克服（まちがえた・自信なし）/
  イメージ図 / フラッシュカード / 英作・語順。絞り込み（部・章・type・難易度・タグ）はどの方法にも掛かる。type を絞っていないとき、カードはフラッシュカードでだけ出す。
- Leitner は5箱（`IL_SRS`: 箱1〜5、間隔 1/3/7/14/30 日、まちがいで箱1）。習得 = 箱4以上。
- 「章と達成度」画面（部ごとの進み具合・章ごとの正答率と習得数。章をタップでその章のミニテスト = クイズの `override`）。
- 英文の 🔊（`core/tts.svelte.ts`、アメリカ英語）。設定で「答え合わせのあとに英文を読む」。部の色 1青 / 2緑 / 3オレンジ / 4紫（ダークでは `--part-mix` で明るく）。

### イメージリンク 反射（imagelink-reflex）

- `public/data/imagelink-reflex/`（静的アセット。編集しない）: `questions/reflex.json` 238問・`cards.json` 60枚・`figures/`（完全版と同じ SVG）。小さいので一度に読む。
- 完全版とは別のモード・別の記録（`eq.progress.imagelink-reflex.v1`）。キーは `r_` の id（問題とカードは重ならない）。箱は完全版と同じ5箱。
- **専用のクイズ画面**（`modes/reflex/screens/ReflexQuiz.svelte`。`QuizMode.quizRoute` でホームのスタート・復習から開く）:
  問題ごとの制限時間 `time_limit_sec`（3〜5秒、細いバー）、選んだ瞬間に採点、正解0.4秒・不正解1.5秒・時間切れ1秒で自動で次へ（タップ・Enter で早送り）。
  解説は出さず、正解と教科書のページだけ。「詳しく読む」は結果画面にまとめる。2×2 の大きな選択肢、キー 1〜4。遷移は 120ms のフェードだけ。
- 仕組みは `modes/reflex/engine.ts`（時刻を引数で渡す。tests/reflex.test.ts）: `QuestionTimer`（一時停止）、`grade`（時間切れ・遅い正解＝制限時間の70%超は「あやしい」= conf low）、
  `ReflexRun`（まちがえた問題を 3〜6 問後に出し直し、2回続けて正解で終わり。上限4回。成績は初回の回答だけ記録）、
  `isReflexive`（直近3回すべて正解かつ50%以内 =「反射できる」。`ItemState.recent` に直近5回の反応時間）。グループ別の反射率が主な指標。
- 出題方法: ウォームアップ（全グループから10問）/ グループ集中・図→語・語→イメージ（20問）/ 弱点（新しい順に20問）/ 暗記カード（すぐ出た／あやしい／出ない）/ タイムアタック（全問・再出題なし、ベストは `Progress.extra.attackBest`）。
- 完全版の「章と達成度」に、その章の反射版の「反射できる」数を出す。
- **図の答えを伏せる**（`modes/reflex/figmask.ts`。データは編集せず表示のときだけ）: 図の見出しに答えの語が書いてあると読むだけで答えられるため、
  その図が表す語（図→語の answer・語→図の prompt_ja）を含む `<text>` を「？」に、「名前：説明」の短い名前（8字以内）も「？」にして説明（コアイメージ）は残す。
  誤答の図も同じように伏せる（名前を読んで消去法で選べない）。読み込み時に全図を fetch して伏せた data URL を作る。詳しく読む画面は元の図。
- 横長の図（縦横比 1.8 以上。56枚中46枚が約3:1）の4択は1列に並べて大きく、アイコン（1.3）は2×2。問題文は型ごとの短い指示（「合う図は？」など）。
  図が描けるようになって（`img.decode()`）から時間を計り始める。残り3割でバーがアクセント色に。
- 動き: 新しい問題は問題文が少し上がり選択肢が25msずつずれて浮かぶ（200ms以内）、正解はポップ・誤答は横揺れ、連続正解は毎回小さく弾み5問ごとに小さな紙吹雪、カードは縦軸で裏返る。

### 総合英語・留学準備（comprehensive）

- **マスターはリポジトリ直下の `comprehensive/`**（編集しない。仕様は `implementation_prompt.md`、`history/` は制作記録でランタイムでは使わない）。
  `scripts/build-comprehensive.ts` が manifest のハッシュ・件数、Schema（`modes/comprehensive/validate.ts` の小さな検証器）、参照（問題・項目・図解・会話・読解・文法）を確かめ、
  `src/generated/comprehensive.json` にまとめる（別チャンク・約330KB gzip。オフラインは SW のプリキャッシュ）。件数は実ファイルが正（項目1,064・通常5,010問・診断60問・図解344・60日）。
- 正本: comprehensive_course.json（通常教材）・curriculum.json（日程と route）・learning_policy.json（学習時間ごとの予算・新規の上限・任意の優先度）・quality_report.json（重複の別名・同じ英語表記の項目＝同じセッションで重ねない。IDは消さない）。
  専用の reference（図解・会話・読解・文法・発音・語彙）は表示と補助練習だけ（同じ問題を二重に登録しない）。
- **専用の学習画面**（`screens/Session.svelte`。ホームの主ボタン「今日の学習を始める／続きから再開する」= `QuizMode.startLabel`、要約に共通の問題数を出さない = `hideCount`）。
  キューは `course.ts` の `planSession`（UI に依存しない）: 復習（前日 → まちがえた → 苦手な段階 → 期限）→ 新しい項目（学習カード → 思い出す問題。前の日の必須の繰り越しが先）→
  今日の演習（必須 → 任意、技能を交互に）→ 会話（その日の会話の問題があれば通しの分岐会話を先に）→ 混合。段階の順に並べ、空の段階は出ない。間違えた問題は最後の「間違い直し」に1回。
  復習が予算を超えたら新規を半分に。総合復習の日（7,14,…,56）は新規なし。Day60 のあと（61）は復習と辞典。
- 学習時間（20/60/90/120分・初期60・設定に保存）は目安。過ぎたら「今の問題のあと」に続ける／終えるを選ぶ。終えても未出題の必須は消化済みにせず次回へ。
- 日程は学習した日ごとに1日進む（`courseDayFor`。休んでも一度に進めない・同じ日は進まない）。ロードマップで次の学習の日を変えられる。日程と習熟度は別。
- 記録: 単位は itemIds（なければ問題ID）。間隔反復は `COMP_SRS`（0/1/3/7/14/30日。0＝当日の再挑戦。ヒント・「あやしい」の正解は箱を進めない＝`SrsConfig.holdOnLow`）。
  1つの回答は `recordMany` で1回だけ保存。`Progress.extra`: ev（習熟度の証拠）・qs（問題ごとの記録）・cd（日程）・fav・diag・conv・audioNA・rec（記録済みの「セッションID:タスクID」＝二重記録の防止）・ms（回答時間）。
  セッションは別キー `eq.comp.session.v1`（キュー・カーソル・結果・自己採点待ち・選択肢の順・会話のノード・学習した時間。回答のたびに保存。日が変わったら新しく作る）。
- 習熟度（`masteryOf`）: 未学習 / 認識（学習カード）/ 想起（思い出す問題に正解）/ 活用（英作文・言い換え・訂正・会話に正解）/ 定着（想起か活用があり、箱4以上＝7日以上あけても正解）。1回の正解で定着にしない。
- 採点（`grade.ts`）: 大文字小文字・空白・文末の句読点・カーリー引用符・語中のカンマ・明示的な短縮形だけ正規化（否定・時制・単複・冠詞は無視しない）。
  一致しなければ誤答にせず、模範解答と語の違いを見せて自己採点（合っていた／あやしい／違った）。言い換えと会話の返答は最初から自己採点。自動と自己採点は別に記録（タグ self）。
  「聞こえた語を選ぶ：A / B」は選択肢のボタン。ヒントは1回（最初の文字と文字数）。
- 音声（`core/tts.svelte.ts`。AI 音声・アメリカ英語の女性の声）: 0.75/1/1.25倍。聞き取りは答えるまで原稿・答えを見せない。
  「音声が使えない」は文字で確認し、聞き取りとしては記録しない（audioNA）。合成音声の限界を表示する。発音の自動採点・録音はしない。
- 図解は `components/Visual.svelte` の1つのレンダラーで16種類すべて（文字のラベル必須・狭い画面は縦に積む・カナと訳は設定で切り替え・例文は折りたたみ）。答えを含む図は答えたあとだけ。
- 会話は `components/Conversation.svelte`（定型ノード。複数の自然な返答も聞き返しも成功。聞き返すと相手は 0.75 倍で言い直す。途中のノードを保存）。読解は架空の資料で、答えたあと根拠の文に印。
- 診断（`screens/Diag.svelte` / `diag.ts`）: Day0・Day60 各30問。通常の学習・間隔反復とは別（extra.diag）。終わるまで答えを見せない・ヒントなし・途中保存。
  自動・自己採点・未回答・音声不可を分けて数え、音声不可は分母から外す。比べるのは両方で答えた分野だけ。TOEIC 換算・進級判定はしない。低い分野は毎日の復習で先に出す。
- 副導線（`screens/Hub.svelte`）: 教材辞典（検索・★）・弱点（まとめて復習）・60日ロードマップ・診断・学習レポート（ChatGPT に貼る文章をコピー）。報告は学習中の 🚩（設定から書き出し）。
- 教材を足すときは `comprehensive/` を差し替えて `npm run validate:comprehensive`。IDは安定させる（問題を直すときも同じIDで、理由を記録する）。

### 自由英単語（custom）

- データファイルなし。ユーザーが登録した単語（`CWord`: id・en・ja・ex?・note?・added）を **設定** `settings.modes.custom.words` に保存する
  （書き出し・読み込みの対象。「学習記録を消去」では消えない）。追加・編集・削除は `modes/custom/words.ts`（今のモードでなくても書ける）。
- 出題（`quiz.ts`。tests/custom.test.ts）: 英→日 `ej:` / 日→英 `je:`（4択。登録4語以上。誤答はほかの登録語から、同じ英単語・同じ文字列は入れない）/
  つづり `sp:`（日本語を見て入力。大文字小文字・前後空白・文末の句読点を無視。文字入力が「出さない」なら外す）。新しく登録した語から出す。
- 単語リスト `custom/words`（追加・同じ英単語の重複チェック・検索・タップで編集・2回タップで削除・まとめて追加 `parseBulk`（タブ・カンマ・「 - 」・「：」）・すべてコピー）。
- 語源英単語・会話チャンク・総合英語の詳細に「＋ 自由英単語に追加」（`modes/custom/AddToMine.svelte`）。4語未満でスタートすると `QuizMode.emptyHint` で追加へ案内。

### 会話チャンク（chunks）

- `data/chunks.json` → `scripts/build-chunks.ts` → `src/generated/chunks.json`（番号の参照・穴埋めの ＿＿＿＿ を検査して警告）。
- `entries[]` 498件（num・section 20章・priority A 300 / B 186 / C 12・chunk・bare・gloss・ex・meaning・exJa・note・region・style・blank・near・sameMeaning・similarMeaning・ambiguous・crossRef）と `pairs[]` 18組。
- 注意: `blank.answer`（例: How often）は `bare`（How often ...?）と形が違う → ③ の答えは `blank.answer`（穴に入る形）。
  別の表現どうしで meaning（6組）・exJa（5組）の文字列が同じものがある → どのパターンでも同じ文字列は選択肢に入れない。

## 設計方針

- Vite + TypeScript + **Svelte 5**（ランタイムが小さく、仮想DOMなし）。UI ライブラリ・アニメーションライブラリは入れない。
- クイズの種類を **モード** として分けている。共通部分（core・screens）はモードに依存しない。

```
src/
  core/            モードに依存しない仕組み（テストあり）
    mode.ts        モードのインターフェース（QuizMode / Question / Choice / Route）
    session.ts     1セッションの組み立て（通常 / 復習モード。mode.pick があれば選び方を任せる）
    srs.ts         間隔反復   review.ts  復習リスト   storage.ts  保存と旧形式の移行
    store.svelte.ts  状態（設定・今のモードの記録・モード切替・秒数）  router.svelte.ts  画面スタック
    spring.ts / transitions.ts / haptics.ts / boot.ts / day.ts / rng.ts / distractors.ts / highlight.ts
  screens/         共通の画面（ホーム・クイズ・QuizCard・結果・復習リスト・設定・学習記録）
  components/      共通部品（Page, Icon, Toggle, Segmented, Example, Num）
  modes/
    index.ts       使えるモードの一覧（設定の「モード」にこの順で並ぶ）
    etymology/     語源英単語（mode.ts, quiz.ts, Prompt/Explain, 設定・記録のセクション, screens/）
    sound/         音声変化（mode.ts, quiz.ts, marks.ts, Prompt, components/Marked など, screens/ 復習ノート）
    chunks/        会話チャンク（mode.ts, quiz.ts, sections.ts, Prompt, components/EntryDetail など, screens/ チャンク辞典）
    imagelink/     イメージリンク（mode.ts, quiz.ts, state.svelte.ts, Prompt/Explain/Interact, screens/ 章と達成度・章の絞り込み・問題の詳細）
    reflex/        イメージリンク 反射（mode.ts, engine.ts, state.svelte.ts, screens/ 専用クイズ・結果・反射率・詳細）
    comprehensive/ 総合英語・留学準備（mode.ts, course.ts, grade.ts, session.ts, diag.ts, validate.ts, state.svelte.ts, components/, screens/）
    custom/        自由英単語（mode.ts, quiz.ts, words.ts, AddToMine, Prompt/Explain/Interact, screens/ 単語リスト）
```

### モードの追加方法

1. **データ**: `data/<名前>.json` に置く（編集しない）。`scripts/build-<名前>.ts` で `src/generated/<名前>.json` に変換し、
   `package.json` の `data` スクリプトに足す（`node scripts/build-data.ts && node scripts/build-sound.ts && node scripts/build-chunks.ts && …`）。
2. **問題生成**: `src/modes/<id>/quiz.ts` に UI に依存しない関数を書く（テストを `tests/<id>.test.ts` に）。
   - `candidates(settings)`: 出題範囲の候補 `{ key, base, group, newOrder }`。key はモードの中で一意（例: `s1:sc-001`）。
     base が同じものは1セッションに1回。newOrder は未習のときの出題順。
   - `question(key, rng)`: 4択の `Question` を返す（`choices` は重複なし・正解を含める。`answer` は正解の位置。`tags` にルールなどを入れると正答率が別に集計される）。
   - 必要なら `pick(input, settings)`: パターンの比率や苦手の優先など、出題の選び方を上書き（省略時は間隔反復の優先順）。
   - 記録の単位とパターンを分けたいとき（会話チャンク）: 候補のキーを記録の単位（表現の id）にし、pick で選んでから
     `c1:ch-001` のようにパターンを付けたキーを返す。question はどちらの形も受け、返す `Question.key` は記録の単位にする
     （復習リストからは id だけで呼ばれるので、そのとき使えるパターンを選ぶ）。
3. **登録**: `src/modes/<id>/mode.ts` で `QuizMode` を実装し、`src/modes/index.ts` の `MODES` に足す。これで設定のモード一覧に出る。
   - `timing`（自動で次へ・制限時間の初期値）、`normalizeSettings`（設定の初期値と正規化。`settings.modes[id]` に保存される）
   - `Prompt`（問題文）と `Explain`（解説）。問題文を残したまま解説を重ねるなら `inlineExplain: true` にして Prompt が `phase` を見て描く
   - `label` / `detailRoute`（結果・復習リストの表示と詳細画面）、`summary` / `stat`（ホームの要約）、`note`（解説の下の注記）
   - 任意: `SettingsSection` / `StatsSection` / `ResultSection`、一覧画面 `browse` と `screens`（名前は `<id>/xxx`）
   - 任意: `srs`（箱の決まり。既定は 0〜5 箱）、`sessionCount`（1回の問題数）、`reportable`（クイズに「この問題を報告」）
   - 4択以外の回答: `Question.interactive` のとき `Interact` がカード全体を描き、`onanswer({ ok, given, conf })` で知らせる。
     `untimed`（制限時間なし）・`advanceSec`（自己採点のあとは短く）。画像の選択肢は `Choice.image`（すべて画像なら 2×2）
   - `startLabel`（主ボタンの文言）・`hideCount`・`recordMany`（1回答を複数の単位に1回の保存で）
   - `quizRoute`（専用のクイズ画面）・`hideTiming`（設定の秒数を出さない）・`Progress.extra`（モード固有の記録）・`recordAnswer` の反応時間
   - クイズの route に `override`（モードの設定に重ねる。章のミニテストなど）を渡せる。`load(s)` はその範囲のデータも読む
4. 記録・復習リスト・タイマー・結果・連続日数は共通部分が自動で扱う（モードごとに別保存）。

- 画面遷移は自作のスタック型ルーター。Route は `{ name, params }`。URL は使わない。
- アニメーションは **transform と opacity だけ**。スプリングは `core/spring.ts` で解いて CSS `linear()` イージングにし、Web Animations API / CSS transition で動かす。`prefers-reduced-motion` ではフェードのみ。
- 保存は localStorage（`core/storage.ts`）。サーバー・アカウントなし。
  - `eq.settings.v2`: 共通設定（問題数・テーマ・触覚・復習の回数・今のモード）＋ `modes[id]`（秒数 advanceSec / answerSec と各モードの範囲）
  - `eq.progress.<モードID>.v1`: モードごとの記録（間隔反復・日ごとの回答数＝連続日数と正答率・復習リスト・タグ別正答率）
  - `eq.reports.<モードID>.v1`: 「この問題を報告」（`core/reports.ts`。イメージリンクの設定から JSON で書き出す）
  - 旧形式（`ety.settings.v1` / `ety.progress.v1`）は最初の起動時に語源英単語モードへ移行し、旧データは残す。書き出し・読み込みは全モード（旧ファイルも読める）。
- **複数端末の同期**（`src/sync/`。手順は `docs/firebase-sync.md`）: Google の無料サービス Firebase（Cloud Firestore・**認証なし**・`firestore/lite`）。設定したときだけ。
  接続設定は `sync/config.ts`（プロジェクト `eigo-loop` を組み込み済み。端末に保存した設定 `eq.sync.v1` の config があればそちらが先＝試験のエミュレーター用）。1台目で20文字の同期コードを作り、ほかの端末で入れる。
  置き場は `eigo/{SHA-256(コード)}`（目次 `{ver, keys}`）と `eigo/{…}/c/{保存キー~印~番号}`（gzip の Bytes、700KB ごと）。決まりは `firestore.rules`（一覧不可・64桁の16進だけ・版は+1だけ）。
  手順 `engine.ts` の `syncOnce`: 目次を読み、保存キーごとに中身が違えば読んでまとめ（`merge.ts`）、違えば置いて目次を版つきトランザクションで更新（重なったらやり直し）。まとめは `canonical`（キーを並べた JSON）で、どちらの端末でも同じ印になる。
  まとめ方: 学習記録は問題ごとに `last` が新しい方・日ごとは多い方・復習リストは合わせて片方で外れたものは外す・extra は中まで合わせて葉は新しい方。
  設定は新しい方だが `audio/typing/selfGrade/theme/haptics/choiceKeys/spaceNext/ttsVoice/ttsDevice` はこの端末のまま、自由英単語は合わせる（消した単語は `gone`）。報告は合わせる、総合英語のセッションは新しい方。中断したクイズは同期しない。
  保存のたびに `sync/touch.ts` の `touched(key)`（storage.ts の write・総合英語のセッション・報告）で時刻を残し、数秒後に同期。起動・戻ったとき・離れるとき・5分ごと。クイズ・学習（modal）の途中はしない。
  取り込んだら store を読み直し（`apply`）、`onPulled` で総合英語のセッションも読み直す。同期の途中にこの端末が書き換えた保存キーは上書きしない（次の同期でまとめる）。失敗したら30秒→2分→5分ごとにやり直す。ほかのタブの保存（storage イベント）も読み直す。試験は `tests/sync.test.ts` と `npm run test:firebase`（エミュレーター。`emulatorHost` で接続）。
- オフライン: `scripts/vite-plugin-sw.ts` がビルド後に dist の全ファイルをプリキャッシュする `sw.js` を生成（文法エラーならビルドを止める）。キャッシュ優先、新版は次回起動から。
  **前の版のキャッシュを1つ残す**（`ety-*` は作った順に今の版と1つ前。AI 音声の `eigo-ai` も `__lazy-versions` に今と前の版のファイルを覚えて残す）。ナビゲーションは今の版のキャッシュの index.html。
  AI 音声を使っている端末では、新しい版を入れるときに新しい版の AI 音声のファイルも先に入れる。新しい版が入ったら（controllerchange）、アプリを離れたとき（modal でなければ）に読み直す（`core/update.svelte.ts`）。
- 出題:
  - `srs.ts` 簡易 Leitner（箱0〜5、間隔 0/1/3/7/16/35 日、まちがい・未回答で箱0）。
    優先度: 期限切れ×前回まちがい → 期限切れ → 未習（学習順）→ 期限前。1セッション内で同じ対象は1回、前回最後の問題を先頭にしない、同じまとまりをなるべく隣接させない。
  - 語源: 選択肢は「同じ語源 → 同じ章 → 全体」の順で、同じ品詞を優先。意味の語句が正解と重なるものは除外。
    出題パターン: 英→日(ej) / 日→英(je, 英→日を学んだ語から) / 語源→意味(rm) / 熟語→意味(ph)。
  - 音声変化: ①聞こえ方当て ②元の英文当て ③原因ルール当て ④症状診断 ⑤元の形当て ⑥同化の対応 ⑦tの行方 ⑧複合変化の順序 ⑨知識問題（キー `s1:`〜`s9:`）。
    比率は ①③⑦ 各20%、残りで40%（`allocate`）。⑧ は難易度「すべて」かつ30問答えてから。未習は苦手なルール（タグ別正答率が低い）から。
    ② の誤答は同じルールの項目からモーラ数が近い順。⑧ は手順を A/B/C で示し、誤答は隣接入れ替え（足りなければ別の並び）。
  - 会話チャンク: ①英→和 ②和→英 ③穴埋め ④使い分け（比率 25:25:35:15）。記録は表現の id（使い分けは `pr-01#a`）。
    誤答は near（形が近い順）→ 同じ章 → 全体から。sameMeaning / similarMeaning（どちら側に書かれていても）と同じ文字列は入れない。
    ambiguous は②に、blank が null は③に出さない。③は頭の単語と語数が正解と同じ候補（How often に対する How long など、
    文に入れても成り立ちやすいもの）を後回しにし、穴の位置で先頭の大文字・小文字をそろえる。
    優先度は自動解放（最初は A、A の習得7割で B、B の7割で C。習得 = 箱3以上 = 3回続けて正解・次の間隔7日以上）か手動。
    新しい表現は1回最大5件（章の順）、残りはまちがえた・期限の来た表現。復習するものが足りないときだけ新しい表現で埋める。
    章ごとの正答率はタグ `sec:N` で集計（苦手な章）。読み上げ（聞き取り問題・例文の読み上げ）は今は入れていない。
  - 秒数はモードごと。自動で次へは正解・不正解で別（`Timing.advanceOkSec` / `advanceNgSec`。旧 `advanceSec` は両方に引き継ぐ: `resolveTiming`）。
    初期値: 語源 正解4・不正解7・制限8秒、音声変化 6・10・12秒、会話チャンク 5・9・10秒、イメージリンク 5・10・15秒（入力・並べ替え・カードは制限時間なし）。
- **復習リスト**（`core/review.ts`）: まちがえた（時間切れを含む）問題は自動で入る。連続で `reviewGoal` 回（初期3, 2〜5）正解すると自動で外れる。
  ホームの「復習する」で、リストの問題だけを出す復習モード（出題範囲・形式の設定は無視）。復習リスト画面で手動で外すこともできる。
- 日付は午前4時区切り（`day.ts`）。
- クイズのタイマーは WAAPI で細いバーを縮めるアニメーションそのもの（`finish` で次へ）。一時停止は `Animation.pause()`。
  `$effect` で `paused` を見るときは、早期 return より前に読んで依存に登録すること（過去にこれで一時停止が効かなかった）。
- クイズのタッチ操作: 長押し（450ms。指が動いたら長押しにしない）の間だけ一時停止、解説中に左スワイプ（70px 以上かフリック）で次の問題へ。
  めくっている途中も入ってくるカードは押せて、押した選択肢はめくり終わったらすぐ回答にする（`pendingChoice`）。
- **読み上げ（AI 音声だけ）**: 入り口は `core/tts.svelte.ts`（`speak` / `stopSpeaking` / `canSpeak` / `prefetchSpeech`。どの画面もここを使う）。仕組みは `core/tts-core.ts`（UI に依存しない。tests/tts.test.ts）。
  **端末の声（Web Speech）は使わない**（聞き取りにくいので、利用者の希望でなくした。設定の「声の種類」もない）。**kokoro-js**（`onnx-community/Kokoro-82M-v1.0-ONNX`、`dtype: 'q8'` 約90MB、ブラウザの中で生成）。
  **読み込み・生成はすべて Web Worker**（`core/kokoro.worker.ts`、画面側は `core/kokoro-client.ts`。`vite.config.ts` の `worker.format: 'es'`）。画面のスレッドで動かすと数秒固まるため。
  Worker の中は1つずつ、押した読み上げ(prio 2) > 次の問題(1) > 全部を先に作る(0)。Worker の中では Safari のとき最初から1スレッド（入れ子の Worker を作らない）。
  **Worker で読めず画面のスレッドで読めた端末**は、そのビルドのあいだ最初から画面のスレッド（`eq.tts.mainOnly.v1` に `__BUILD__`。両方だめなときは覚えない）。画面のスレッドのときは先読みをせず、全部を先に作るは1件ごとに休む。
  **失敗したら**（読み込み・生成・90秒進まない・生成60秒・無音）: エンジンを捨てて（`core.reset`）もう1回だけ試す。それでもだめなら `console.error('[tts] …')`、画面の上に短く知らせ（`tts.notice`、`TtsStatus` の `.tn`、5秒）、onend を呼ぶ。
  失敗を覚えて AI 音声を止めることはしない（次に押したらまた読み込みから）。読み込んだあとに Worker が止まったら（`onDead`）作り直す。時間切れ・やめた読み込みは Worker を terminate。
  あとから読む部分（`import()`）が undefined・失敗なら「AI 音声の部品を読み込めませんでした（…）」。両方の読み込みがファイルの失敗なら `requestReload`（ホームなどで1回だけ読み直す）。
  原因だった不具合: 新しい版の Service Worker が前の版のキャッシュを消し、サーバーからも前の版のファイルが消えていたので、動いている前の版の画面が AI 音声の部品を読めなかった（上の「オフライン」と「デプロイ」）。
  読み上げを押し直したら、前の読み上げのまだ始まっていない生成は取り消す（`AbortSignal` → Worker に cancel。取り消しはエラーにしない）。
  既定は WASM（安定。複数スレッドで失敗したら1スレッドでやり直す）。設定「計算のしかた」で WebGPU を試せる（作った音声が無音・NaN なら `audible` で失敗にし、その起動中は WASM に戻す）。声はアメリカ英語の女性だけ（af_heart 初期・af_bella・af_nicole・af_sarah。前の版の自動・イギリス英語・男性の声は af_heart に）。
  速さは rate をそのまま speed に。直近30件の音声をメモリに覚え、作った音声はすべて端末に保存（`core/tts-store.ts`、Cache API `eigo-tts-audio`、16bit。鍵は 声|速さ|英文）。総合英語は次の聞き取りを先に作る（読み込み済みのときだけ）。
  設定「全部の音声を先に作る」: `QuizMode.speechTexts`（総合英語は聞き取り→単語→例文、イメージリンク、自由英単語）を順に作って保存（`pregenerateAll`。作ってある分は飛ばす・途中でやめられる・アプリを開いている間だけ。読み込めなければ止める）。
  初回はモデルをダウンロード（初めて読もうとしたとき、または設定の「先にダウンロード」）。その間、読み上げボタンは押せず進み具合の輪（`.tts-wait`）、画面のいちばん上に細い進み具合の線（`TtsStatus`。ほかの部品に重ならない）。
  モデルは transformers.js が Cache API（transformers-cache）、声は kokoro-voices に保存し、2回目からはダウンロードしない。保存済みなら起動の2.5秒後に裏で読み込む（`initTts`）。
  ONNX Runtime の wasm と .mjs はアプリと一緒に配り（既定の jsdelivr は使わない＝オフラインで動く）、Service Worker は最初からは入れず初めて使ったときに `eigo-ai` キャッシュへ（`LAZY`）。
  Service Worker が全レスポンスに COOP/COEP を付けて cross-origin isolated にする（wasm が複数スレッドで動く。外へは CORS の fetch だけなので require-corp でよい）。
  iOS は `navigator.audioSession.type = 'playback'`（消音スイッチでも鳴る）。押した瞬間（`unlockAudio`）に AudioContext を resume して無音を1つ鳴らす（生成に数秒かかっても鳴らせる）。
  鳴らして 0.8 秒たっても AudioContext が running でなければ、resume し直して最初から（2回目は AudioContext を作り直す）。それでもだめなら知らせる。閉じられた AudioContext は作り直し、画面に戻ったら resume。
  読み込み中は押したボタンに進み具合の輪、生成中は回る弧（`.tts-gen`）と上の線が流れる。
  設定「音声の診断」（`runDiagnosis`）: 音を出す（ピッ）→ 環境（スレッド・WebGPU）→ モデルの保存（大きさ）→ 読み込み（Worker／画面のスレッド・Worker の失敗の理由）→ 音声を作る（秒・音の大きさ）→ 鳴らす を ✓/× で見せる。
  設定（`ttsVoice/ttsDevice`）は端末ごと。前の版の `ttsDevice: 'auto'` は WASM として読む。前の版の `ttsEngine` は読み捨てる。
  試験: WebKit（Playwright の webkit）でも読み込み・生成・再生と「新しい版が出たあとの前の版の画面」を確かめた。
  `npm i` の `onnxruntime-node` が Linux で CUDA をダウンロードしようとして失敗するので `.npmrc` で止めている。
- **正誤はすべて自動で判定する（自分で正誤を決める問題はない）**: `Settings.selfGrade` はいつも false（設定の項目もない）。言い換え・会話の返答・英作文・自己採点の練習問題・フラッシュカード・反射版の暗記カード・診断の自己採点の問題は出さない。
  入力の答えは大文字小文字・空白（すべて）・文末の句読点・カーリー引用符・短縮形を区別しない（`grade.ts` の `squash`・自由英単語の `normWord`）。一致しなければそのまま不正解（模範解答と違いを見せる）。「頭の中で」もなくした（前の版の設定は「入力する」）。
- **今の状況に合わせる**（全モード共通の設定 `Settings.audio` / `Settings.typing`。設定と一時停止の画面 `components/SituationToggles.svelte`）:
  音声を使う（オフ: 総合英語の聞き取り・書き取りを出さず＝`course.ts` の `allowedBy`、自動の読み上げ・🔊を出さない）、
  文字を入力する問題（入力する / 出さない＝総合英語の入力問題・イメージリンクの short・自由英単語のつづりを外す）。
  自己採点の問題を出す（`Settings.selfGrade`。オフ: 総合英語の言い換え・会話の返答＝`needsSelf`、イメージリンクの英作文・自己採点の練習問題・カード、反射版の暗記カードを出さず、
  総合英語の入力が模範解答と一致しなければそのまま誤答。「頭の中で」も自己採点なので `typingOf` で「出さない」扱い）。
  総合英語で再開したキューに対象外の問題が残っていたら `excluded` として記録せずに飛ばす。
- **横画面・iPad・パソコン**: 幅 760px 以上は `--pad-x` で中央の列（720px）にまとめる。横向き（640px 以上）は `--pad-x-wide`（最大 1080px）で、
  クイズ・反射版は問題（解説）を左・選択肢を右、ホームは見出しを左・スタートと記録を右（`.side`）。背の低い横向き（520px 以下）は詰める。manifest は `orientation: any`。
- **パソコン（マウス・キーボード）**: スワイプの代わりに、解説中の「次へ」ボタン（タッチ端末では同じ場所が「スワイプで次へ」で押しても進む）・
  マウスで左へドラッグ（答えたあとの選択肢は `pointer-events: none` で下のカードに通す）・Enter / →。マウスでは長押しの一時停止をしない（ゆっくりクリックでも選べる）。
  ページは Esc・Alt+←・マウスの戻るボタンで戻る（`App.svelte`。modal のクイズ・入力中・重なり表示中は除く）。ホームは Enter でスタート・R で復習。
  選択肢にキー 1〜4 の印、ポインターを合わせると浮く（`.press`）・一覧の行は背景、キーボード操作のときだけフォーカスの輪（`:focus-visible`）、細いスクロールバー。
  図の拡大はドラッグで動かせて Esc で閉じる（クイズの Esc より先に capture で受ける。報告シートも同じ）。案内の「タップ」は `core/pointer.ts` で「クリック」に。
  これらは `@media (hover: hover) and (pointer: fine)` の中だけ（iOS でホバーの見た目が残らないように）。
- **キーボード**（`core/keys.ts`。設定「キーボード」）: 選択肢は `Settings.choiceKeys`（A S D F 初期・J K L ;・Q W E R・1 2 3 4。`e.code` で判定＝日本語入力中でも効く）、数字 1〜9 はいつでも。
  次へは Enter・→ と、`spaceNext`（初期オン）でスペース。P で一時停止、Esc でやめる・戻る。自己採点（違った／あやしい／合っていた）・カード（もう一度／覚えた）も選ぶキーの順。
  入力欄の中では使わない（入力の問題は今まで通り）。共通のクイズ・反射版・総合英語（次へのキーで「覚えた・次へ」「答えを見る」も押す）・イメージリンク・自由英単語・結果画面（次へのキー＝もう一度）・ホーム（Enter・スペースでスタート）。
  選択肢の右端の印は設定のキー。`choiceKeys` / `spaceNext` は端末ごと（同期しない）。
- **一時停止と中断**（電車の乗り換えなど）: クイズ・反射版・総合英語のヘッダーに一時停止ボタン（キーボード P）。`components/PauseOverlay.svelte` は「再開する」を押すまで出たまま。
  アプリを離れたら（visibilitychange）一時停止のまま戻る（勝手に再開しない）。共通のクイズは回答・一時停止・離れたとき・✕で `core/suspend.ts`（`eq.quiz.suspend.v1`）に保存し、
  ホームの「中断したクイズを再開」から次の問題で続ける（答えた問題は記録済みなので二重に記録しない。最後まで解く・新しく始めると消える）。
- **連打・遷移中のタップを捨てない**: ルーターは遷移中（約0.55秒）に来た「戻る」「開く」を1つ覚えて、遷移のあとに実行する
  （同じ画面を開く連打・戻る途中の「戻る」は捨てる＝2画面戻らない）。押せない状態のボタンは作らず、押したら次へ進める（反射版の正誤の表示中など）。
  キーボード: 1〜4 で選ぶ、解説中は Enter（→）で次へ、Esc でやめる（入力欄の中では使わない）。図の拡大など `core/overlay.svelte.ts` の重なり表示中は一時停止。
- 問題の切り替えは**カルーセル**（`screens/Quiz.svelte`）: 次の問題のカードを右に並べ、スワイプでは指についてきて、
  自動で進むときも同じ横めくりで動く。めくり終えたら右のカードをそのまま今の問題にする（要素を作り直さないのでちらつかない）。
- 起動（`core/boot.ts`）: フォントの読み込みと画面サイズ・セーフエリアの確定（150ms 変わらない）を待ってから `html.booted` を付け、
  ホームの `[data-intro]` を上から順に出す。iOS は起動直後に高さが変わり、そのまま描くと「下からカクッ」と見えるため。
  起動画面（splash）は背景色だけ（ロゴを置くと、アプリに切り替わる瞬間に位置がずれて見える）。
- 出てくる動き: ページは見出しが下からせり上がり（`PageHero`）、中身は下から「ヌルッ」と順に、パネル・一覧の中の行もさらに1行ずつ遅れて出る（`Page` の intro）。
  数字は 0 から数え上がる（`Num`。from 既定 0・最初は delay）。棒は 0 から伸びる（app.css の `[style*='scaleX']` と `@starting-style`）。あとから増えた一覧の行も下から浮かぶ。
  設定でモードを切り替えると、そのモードの設定が下から入れ替わる。総合英語の答え合わせ・まとめも順に浮かぶ。
- ホームの背景（`components/HomeBackdrop.svelte`）: 今のモードの英語（`QuizMode.backdrop`、無ければ基本の前置詞・動詞）を大きな輪郭文字で3列ゆっくり左右に流し（86〜130秒で一周）、
  学習した語はアクセント色、輪の矢印が60秒で一回り。起動ごとに語が変わる。transform だけ・ほかの画面を開いている間は止める・パソコンはポインターで少し奥行き。時間帯のあいさつと続けた日数。輪郭文字は `paint-order: stroke fill`（可変フォントの重なった輪郭の線を背景色で隠す）。
  ホームの見出しは語ごとに下からせり上がる（モードを変えたときも）、今日の目標（1回分×2）の棒、同期中は右上に状態（押すと設定）。結果画面は正答率の棒（8割の印）。
- **押したらすぐ反応する**: ホームのスタートは押した瞬間に矢印が回る輪になり（データの読み込みのあいだ）、AI 音声は Worker なので画面は止まらない。総合英語のヘッダーは右（一時停止・報告）を横に並べる（縦に積むと進み具合の棒と重なった）。
- 動きの方針: 急に変わる・点滅するものは置かない。出てすぐ消える演出はしない。数字は `components/Num.svelte` で数え上げて弾む。
  画面の差し替え（クイズ → 結果）も右から重ねるスライド（`router.replace`）で、背景だけになる瞬間を作らない。
## デザイン

- 白・黒＋アクセント1色（#3d5afe / ダーク #7088ff）。音声変化のルール色は意味のある色として例外（マーキング・バッジ・バー）。
- アプリ名は EIGO LOOP（ロゴは太枠に2行「EIGO / LOOP」、アイコンは青地に白い輪の矢印と E）。
- ANYCOLOR のサイトを参考に、「極太の欧文見出し（`.display`, Inter 850）」と「太い黒枠（`--frame` / `--ink`）」で全画面を統一する。
  - 画面の見出しは `components/PageHero.svelte`（日本語の小見出し＋極太の欧文。`*語*` はアクセント色）。ホームと同じ構成。
  - 操作する一覧・パネル（設定・一覧・記録）は `--panel-border`（太い黒枠）。`.ui-group` / `.ui-item` / `.ui-h2`（左に黒い短い棒）を使う。
  - 読み物のカードが続く所（語源ツリー・講ノート・まちがえた一覧）は `--card-border`（一段細い灰色の枠）で重くしない。
  - セグメントは太枠＋選択中はアクセント色、トグルは押している間つまみが伸びる、検索欄は `components/SearchField.svelte`（✕で消せる）。
  - 数字は `Num` で数え上げ、記録の棒は下から順に伸び、ページの中身は開くと上から少しずつ浮かぶ（`Page` の intro）。復習リストで外した行は横へ抜けて残りが詰まる（FLIP）。
- クイズは回答後も選択肢を見せたまま、上半分（問題のエリア）が解説に入れ替わる。
- 画像の選択肢は、読み込んだ図がすべて横長（1.8 以上）なら1列で大きく、そうでなければ 2×2（`QuizCard`）。
- 会話チャンクの回答後: 問題文はそのまま（inlineExplain）、表現・意味・例文・補足が順にフェードイン（問題文と同じものは繰り返さない）。
  ③は空所に正解が「ポン」と入る。バッジ NZ／英／豪／米・丁寧／口語。
- 音声変化の回答後: 英文はそのまま（inlineExplain）、マーキングが左から順に浮かび上がる（線は transform、弧は stroke-dashoffset）。
  連結でつながる語は折り返さないまとまりにし、弧は固定幅のすき間の下に置く（画面幅で崩れない）。続いて聞こえ方・理由がフェードイン。
  正誤の行の場所は回答前から確保して、英文が動かないようにする。
- 正誤は色だけに頼らない: 状態行は「◯ 正解」/「× 不正解（黒地）」でバッジが弾む、
  選んだ誤答は破線の枠＋取り消し線＋「あなたの答え」、正解の選択肢には ◯ 印。
- 手応えの演出: ヘッダーの点（正解=青・不正解=黒）が弾む、2問以上の連続正解バッジ、解説は上から順に浮かび、
  語の成り立ち（接頭辞・語根・接尾辞の箱）は1つずつ組み上がる。結果はスコアを数え上げ、8割以上で紙吹雪（青と黒の図形）。

## iPhone 表示（重要）

- `apple-mobile-web-app-status-bar-style` は **`default`**。コンテンツをステータスバーの下に潜り込ませない
  （`black-translucent` だとダイナミックアイランドと重なり、ライト背景では時計が白文字で見えない）。
  ステータスバーの色は `theme-color`（ライト/ダーク別）で背景色に合わせる。
- それでも全画面で描画される場合に備え、上下の余白は常に `env(safe-area-inset-*)` + 余裕分をとる
  （`--pad-top` / `--pad-bottom`、app.css）。画面の角は丸いので、最上部・最下部の要素は端に寄せない。
- `npm run shots` はダイナミックアイランド・角丸・ホームインジケーターを重ねた「最悪ケース（全画面描画）」で撮る。

## 要件（元の依頼の要点）

- 初回読み込み後は完全オフライン。起動1秒以内、操作の遅延なし、バンドルは小さく。
- ホーム画面に追加でスタンドアロン起動（セーフエリア・ステータスバー色・アイコン）。
- シンプル・ミニマル。余白広め、文字大きめ。白・黒系＋アクセント1色（正解=アクセント、不正解=グレー＋✕＋横揺れ）。ダークモードは OS 追従（設定で固定も可）。
  日本語は system-ui（ヒラギノ）、英語は Inter（ラテン文字サブセットを同梱）。
- スプリング系アニメーション、タップ時の縮小、スワイプバック、ネイティブ慣性スクロール。ダブルタップ拡大・選択ハイライト等は無効。
- 触覚: `navigator.vibrate` があれば使う。iOS Safari には無いので iOS 18+ の `<input switch>` を使う方法で代用（設定でOFF可）。
- ホームの大きな「スタート」1タップで、選んでいるモードのクイズを前回設定のまま即開始。モードの選択は設定で（ホームはスタート上にモード名を小さく出すだけ）。
- 1問: 4択 → 即正誤 → 解説（意味・語源分解・例文）→ **設定秒数で自動で次へ**。秒数は正解のとき・不正解のときで別（モードごと。2〜15秒）。左スワイプですぐ次へも可。
  回答の制限時間（初期8秒, 5〜15）を過ぎたら未回答（不正解）。長押し中は一時停止。
- 1セッション10問（設定可）。終了時に結果とまちがえた語の一覧。
- 画面: ホーム／クイズ／結果／単語帳（章→語源→単語、検索、語源メモ、単語ツリー）／設定／学習記録（連続日数・正答率・苦手な単語）。
- コミットは小さく、日本語のメッセージで。
