require('dotenv').config();
const express = require('express');
const path = require('path');
const rateLimit = require('express-rate-limit');
const Anthropic = require('@anthropic-ai/sdk');

const app = express();
const PORT = process.env.PORT || 3011;
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';

// 個人データ(豆・日々のメモ・写真)はサーバーに一切保存しない(端末内IndexedDBのみ、CLAUDE.md参照)。
// このサーバーの唯一の役割は /api/identify によるAI自動入力の中継。
if (!ANTHROPIC_API_KEY) {
  console.warn(
    '[警告] ANTHROPIC_API_KEY が .env に設定されていません。' +
      ' /api/identify は常にエラーを返します(他の機能には影響しません)。'
  );
}

// sw.jsはブラウザのService Worker更新検知を妨げないよう、明示的にキャッシュ無効化ヘッダーを付与する
// (sg-weekend-app/sg-bus-naviと同じ前例を踏襲)。
app.get('/sw.js', (req, res) => {
  res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'sw.js'));
});

// アプリ紹介ページ(2026-11-28追加、sg-bus-navi/sg-weekend-appのabout.htmlパターンを踏襲)。
// express.staticの拡張子なしルーティングには頼らず、/aboutへの明示的なルートで返す。
app.get('/about', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'about.html'));
});

app.use(express.static(path.join(__dirname, 'public')));

// 画像(data URL、base64)を本文に含むリクエストのための上限。
// SPEC上の画像サイズ上限は約8MB、base64化で約1.37倍に膨らむため余裕を見て12mbとする。
app.use(express.json({ limit: '12mb' }));

/* ══════════════════════════════════════════════
 * CORS(iOSネイティブアプリ/Capacitor・Web版からのクロスオリジンfetch許可)
 * sg-weekend-app/sg-bus-naviと同じ許可オリジンリストの考え方を踏襲。
 * ══════════════════════════════════════════════ */
const ALLOWED_ORIGINS = [
  'capacitor://localhost',
  'ionic://localhost',
  'http://localhost',
  'https://coffee.willoa.net',
];
app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// /api/identifyは画像送信+AI呼び出しを伴う重い処理のため、他のエンドポイントより厳しく制限する。
const identifyLimiter = rateLimit({
  windowMs: 60 * 1000, // 1分
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a moment and try again.' },
});

// /api/recommendは「まとめて振り返る」意図的な操作で連打の正当な理由が薄いため、
// /api/identify(1分10回)よりやや厳しくする(設計書1参照)。
const recommendLimiter = rateLimit({
  windowMs: 60 * 1000, // 1分
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a moment and try again.' },
});

// /api/bean-insightも/api/recommendと同じく明示的なボタン操作のみで呼ばれる
// (豆カード展開時の自動実行はしない)ため、同じ厳しさにする。
const beanInsightLimiter = rateLimit({
  windowMs: 60 * 1000, // 1分
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a moment and try again.' },
});

// /api/feedbackはLINE Push送信を伴うため、連打によるLINE通知の乱打を防ぐ目的で制限する
// (sg-weekend-appの/api/feedbackと同じ考え方)。
const feedbackLimiter = rateLimit({
  windowMs: 60 * 1000, // 1分
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a moment and try again.' },
});

const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // SPEC §4: 画像サイズ上限 約8MB
const MAX_RECOMMEND_ENTRIES = 50; // /api/recommend に送るエントリ件数の上限
const MAX_BEAN_INSIGHT_ENTRIES = 50; // /api/bean-insight に送るエントリ件数の上限

const ROAST_VALUES = ['浅煎り', '中浅煎り', '中煎り', '中深煎り', '深煎り'];
const PROCESS_VALUES = ['ウォッシュド', 'ナチュラル', 'ハニー', 'その他'];

const IDENTIFY_BEAN_TOOL = {
  name: 'identify_bean',
  description: '写真と(必要な場合の)Web検索結果から、コーヒー豆の基本情報を1件報告する。調査が終わったら必ず最後にこのツールを呼ぶこと。',
  input_schema: {
    type: 'object',
    required: ['confidence'],
    properties: {
      name: { type: 'string', description: '豆の名前' },
      shop: { type: 'string', description: '購入先・店名' },
      origin: { type: 'string', description: '産地' },
      roast: { type: 'string', enum: ROAST_VALUES },
      process: { type: 'string', enum: PROCESS_VALUES },
      taste: {
        type: 'object',
        description: '読み取れた場合のみ、各1〜5の整数で推定する',
        properties: {
          酸味: { type: 'integer', minimum: 1, maximum: 5 },
          苦味: { type: 'integer', minimum: 1, maximum: 5 },
          甘味: { type: 'integer', minimum: 1, maximum: 5 },
          コク: { type: 'integer', minimum: 1, maximum: 5 },
          香り: { type: 'integer', minimum: 1, maximum: 5 },
        },
      },
      flavor_notes: { type: 'string', description: '公式の風味説明(分かる場合のみ)' },
      source_url: { type: 'string', description: '参照した公式ページのURL(分かる場合のみ)' },
      confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    },
  },
};

const RECOMMEND_TOOL = {
  name: 'recommend_beans',
  description: 'ユーザーの★評価付きの記録傾向から、次に試すとよさそうな実在のコーヒー豆商品をWeb検索で調べて3件まとめて報告する。',
  input_schema: {
    type: 'object',
    required: ['summary', 'recommendations'],
    properties: {
      summary: { type: 'string', description: 'これまでの記録から読み取れる好みの傾向を要約する一言(1〜2文)' },
      recommendations: {
        type: 'array',
        minItems: 3,
        maxItems: 3,
        items: {
          type: 'object',
          required: ['name', 'shop', 'reason'],
          properties: {
            name: { type: 'string', description: '実在する商品名' },
            shop: { type: 'string', description: '販売元・ロースター名' },
            origin: { type: 'string', description: '産地(分かる場合)' },
            roast: { type: 'string', enum: ROAST_VALUES, description: '焙煎度(分かる場合)' },
            process: { type: 'string', enum: PROCESS_VALUES, description: '精製方法(分かる場合)' },
            source_url: { type: 'string', description: '参照した販売ページ・公式ページのURL' },
            reason: { type: 'string', description: 'この商品を勧める理由と期待される風味の一言' },
          },
        },
      },
    },
  },
};

const BEAN_INSIGHT_TOOL = {
  name: 'bean_insight',
  description: '特定の1つの豆について、ユーザー自身が書いた記録(ひとこと・評価・淹れ方)から読み取れる傾向や印象を一言で報告する。',
  input_schema: {
    type: 'object',
    required: ['comment'],
    properties: {
      comment: { type: 'string', description: '記録から読み取れる傾向・印象を日本語60字程度の一言で(断定しすぎず、親しみのある客観的なトーン)' },
    },
  },
};

// 豆名・店名・写真は送らない(この豆単体の分析であってもデータ最小化方針は
// /api/recommendと同じにする、設計書1参照)。web_searchは使わない。
async function analyzeBeanInsight(entries) {
  if (!ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not set');
  const client = new Anthropic({ apiKey: ANTHROPIC_API_KEY });

  const messages = [
    {
      role: 'user',
      content: [{ type: 'text', text: JSON.stringify(entries) }],
    },
  ];

  const res = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 512,
    system: `あなたはコーヒー豆の記録アプリ「Bean Diary」のアシスタントです。
ユーザーがある1つの豆について書いた記録(各要素は text[ひとこと本文]・rating[0〜5の評価、0.5刻み]・brew[淹れ方]のJSON配列)を受け取り、
この豆についてユーザーがどう感じているか、記録から読み取れる傾向や印象を一言でまとめてください。
重要な制約: 記録に書かれていないことを推測で付け足さないこと。実在の商品名・ブランド名は出さないこと(そもそも渡されません)。
必ず bean_insight ツールを1回呼んで結果を報告してください。`,
    messages,
    tools: [BEAN_INSIGHT_TOOL],
    tool_choice: { type: 'tool', name: 'bean_insight' },
  });

  if (res.stop_reason === 'refusal') throw new Error('request refused');

  const toolUse = res.content?.find((b) => b.type === 'tool_use' && b.name === 'bean_insight');
  if (!toolUse) throw new Error('bean_insight tool not called');
  return toolUse.input;
}

// web_searchを使い、実在する商品をおすすめする(2026-11-28変更。以前はハルシネーション
// 対策としてWeb検索なし・特徴の組み合わせのみを提案していたが、ユーザーから
// 「具体的な豆を紹介してほしい」との要望があり、identifyBean()と同じ
// 「検索結果に基づいてのみ報告する」方針に切り替えた)。
// identifyBean()と同じpause_turn再送ループが必要(tool_choiceは強制しない)。
async function recommendBeans(entries) {
  if (!ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not set');
  const client = new Anthropic({ apiKey: ANTHROPIC_API_KEY });

  const messages = [
    {
      role: 'user',
      content: [{ type: 'text', text: JSON.stringify(entries) }],
    },
  ];

  const requestParams = {
    model: 'claude-sonnet-4-6',
    max_tokens: 1536,
    system: `あなたはコーヒー豆の記録アプリ「Bean Diary」の好み分析アシスタントです。
ユーザーの★評価付きの記録(各要素は origin[産地]・roast[焙煎度]・process[精製方法]・brew[淹れ方]・rating[0〜5の評価、0.5刻み]のJSON配列)を受け取り、
評価の傾向から好みを分析し、web_searchで実在する販売中のコーヒー豆商品を探して3件おすすめしてください。
重要な制約: 検索で実際に見つかった、現在購入できそうな商品のみを報告すること。検索せずに記憶から商品名を
作り出さないこと(不正確な情報になるため)。見つからない項目(origin/roast/process等)は無理に埋めず省略してよいが、
name(商品名)・shop(販売元)・reason(理由)・source_url(参照URL)は必ず埋めること。
調査が終わったら、必ず recommend_beans ツールを1回呼んで結果を報告してください。`,
    messages,
    tools: [
      { type: 'web_search_20260209', name: 'web_search', max_uses: 5 },
      RECOMMEND_TOOL,
    ],
  };

  let res = await client.messages.create(requestParams);

  for (let resumeCount = 0; res.stop_reason === 'pause_turn' && resumeCount < 5; resumeCount++) {
    messages.push({ role: 'assistant', content: res.content });
    res = await client.messages.create({ ...requestParams, messages });
  }

  if (res.stop_reason === 'refusal') throw new Error('request refused');

  const toolUse = res.content?.find((b) => b.type === 'tool_use' && b.name === 'recommend_beans');
  if (!toolUse) throw new Error('recommend_beans tool not called');
  return toolUse.input;
}

// サーバー側ツール(web_search)はAPI内部で最大10回まで自動反復し、それを超えると
// stop_reason:'pause_turn'で一旦返ってくる。SPEC §4通り、その場合は会話をそのまま
// 再送して継続する(最大5回まで)。tool_choiceは強制しない(強制するとweb_searchが
// 使えなくなるため、システムプロンプト側で「最後に必ずidentify_beanを呼ぶ」よう指示する)。
async function identifyBean(base64Data, mediaType) {
  if (!ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not set');
  const client = new Anthropic({ apiKey: ANTHROPIC_API_KEY });

  const messages = [
    {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64Data } },
        { type: 'text', text: 'このコーヒー豆のパッケージ写真から情報を推定してください。' },
      ],
    },
  ];

  const requestParams = {
    model: 'claude-sonnet-4-6',
    max_tokens: 1536,
    system: `あなたはコーヒー豆の記録アプリ「Bean Diary」の自動入力アシスタントです。
写真(パッケージ・ラベル)から豆の名前・店名・産地等を読み取り、必要なら web_search で公式サイト・販売ページを
数回(2〜3回程度で十分、多くても)調べて、風味説明(flavor_notes)や参照URL(source_url)等の補足情報を集めてください。
調査が終わったら、推測で埋めるのではなく確認できた情報だけを使い、必ず identify_bean ツールを1回呼んで結果を報告してください
(写真やWeb検索だけで終わらせず、最後に必ずこのツールを呼ぶこと)。読み取れない・確認できない項目は省略してください
(フォーム側は空欄のままになります)。confidenceは、豆・店名がはっきり特定できた場合は"high"、一部の情報のみ読み取れた場合は"medium"、
ラベルがほとんど読めない・推測に近い場合は"low"としてください。
このアプリのUIは日本語固定のため、origin(産地)・flavor_notes(風味説明)は英語のパッケージ・公式サイトから読み取った場合でも
基本的に日本語に訳して書いてください(例: "Ethiopia"→"エチオピア"、英語の風味説明→自然な日本語の説明文)。
ただしname(豆の名前)・shop(店名)は商品名・固有名詞なので原文の表記のまま変えないでください。`,
    messages,
    tools: [
      { type: 'web_search_20260209', name: 'web_search', max_uses: 3 },
      IDENTIFY_BEAN_TOOL,
    ],
  };

  let res = await client.messages.create(requestParams);

  for (let resumeCount = 0; res.stop_reason === 'pause_turn' && resumeCount < 5; resumeCount++) {
    messages.push({ role: 'assistant', content: res.content });
    res = await client.messages.create({ ...requestParams, messages });
  }

  if (res.stop_reason === 'refusal') throw new Error('request refused');

  const toolUse = res.content?.find((b) => b.type === 'tool_use' && b.name === 'identify_bean');
  if (!toolUse) throw new Error('identify_bean tool not called');
  return toolUse.input;
}

app.post('/api/identify', identifyLimiter, async (req, res) => {
  try {
    const { image } = req.body || {};
    if (!image || typeof image !== 'string') {
      return res.status(400).json({ error: 'image is required' });
    }
    const match = image.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!match) {
      return res.status(400).json({ error: 'invalid image data URL' });
    }
    const [, mediaType, base64Data] = match;
    const sizeBytes = Buffer.byteLength(base64Data, 'base64');
    if (sizeBytes > MAX_IMAGE_BYTES) {
      return res.status(413).json({ error: 'image too large (max 8MB)' });
    }

    const result = await identifyBean(base64Data, mediaType);
    res.json(result);
  } catch (err) {
    console.error('[identify] error', err);
    res.status(500).json({ error: 'failed to identify bean' });
  }
});

app.post('/api/recommend', recommendLimiter, async (req, res) => {
  try {
    const { entries } = req.body || {};
    if (!Array.isArray(entries) || entries.length === 0) {
      return res.status(400).json({ error: 'entries must be a non-empty array' });
    }
    if (entries.length > MAX_RECOMMEND_ENTRIES) {
      return res.status(400).json({ error: `entries must be at most ${MAX_RECOMMEND_ENTRIES} items` });
    }

    const result = await recommendBeans(entries);
    res.json(result);
  } catch (err) {
    console.error('[recommend] error', err);
    res.status(500).json({ error: 'failed to analyze preferences' });
  }
});

app.post('/api/bean-insight', beanInsightLimiter, async (req, res) => {
  try {
    const { entries } = req.body || {};
    if (!Array.isArray(entries) || entries.length === 0) {
      return res.status(400).json({ error: 'entries must be a non-empty array' });
    }
    if (entries.length > MAX_BEAN_INSIGHT_ENTRIES) {
      return res.status(400).json({ error: `entries must be at most ${MAX_BEAN_INSIGHT_ENTRIES} items` });
    }

    const result = await analyzeBeanInsight(entries);
    res.json(result);
  } catch (err) {
    console.error('[bean-insight] error', err);
    res.status(500).json({ error: 'failed to analyze bean' });
  }
});

app.get('/api/version', (req, res) => {
  const { version } = require('./package.json');
  res.json({ version });
});

// POST /api/feedback — フィードバック受信 → LINE Push送信(sg-weekend-appと同じ宛先・方式)。
// 個人データはサーバーに保存しない方針のため、フィードバック本文もDBには残さずそのままLINEへ中継するのみ。
app.post('/api/feedback', feedbackLimiter, async (req, res) => {
  const { message } = req.body || {};
  if (!message || !message.trim()) {
    return res.status(400).json({ error: 'message is required' });
  }

  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  const userId = process.env.LINE_USER_ID;
  if (!token || !userId) {
    console.error('LINE credentials not set');
    return res.status(500).json({ error: 'LINE not configured' });
  }

  const now = new Date().toLocaleString('ja-JP', {
    timeZone: 'Asia/Singapore',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  });

  const lineMessage = `📨 Bean Diaryにフィードバックが届きました\n\n${message.trim()}\n\n🕐 ${now} (SGT)`;

  try {
    const response = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify({
        to: userId,
        messages: [{ type: 'text', text: lineMessage }],
      }),
    });

    if (!response.ok) {
      const err = await response.text();
      console.error('LINE push error:', err);
      return res.status(500).json({ error: 'LINE push failed' });
    }

    console.log(`📨 フィードバック送信完了 (${now})`);
    res.json({ ok: true });
  } catch (e) {
    console.error('LINE push exception:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.listen(PORT, () => {
  console.log(`Bean Diary server listening on port ${PORT}`);
});
