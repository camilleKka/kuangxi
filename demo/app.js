/* =========================================================
   Say Something ☕ — 本地演示版
   说明：所有数据保存在浏览器 localStorage，不上传服务器。
   录音、计时、音频特征分析、浏览器语音识别与朗读均为真实能力；
   发音评分与词群提取在演示版中由本地规则计算，界面已明确标注。
   ========================================================= */

/* ---------- 小工具 ---------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const uid = (p = 'id') => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad2 = n => String(n).padStart(2, '0');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dateStr = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmtClock = sec => {
  sec = Math.max(0, Math.round(sec));
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${pad2(m)}:${pad2(s)}`;
};
const fmtDur = sec => {
  sec = Math.round(sec);
  if (sec < 60) return `${sec} 秒`;
  const m = Math.floor(sec / 60), s = sec % 60;
  return s ? `${m} 分 ${s} 秒` : `${m} 分钟`;
};
const fmtDateCN = ds => {
  const [y, m, d] = ds.split('-').map(Number);
  return `${m} 月 ${d} 日`;
};
const today = () => dateStr();

function toast(msg) {
  const root = $('#toastRoot');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; }, 2000);
  setTimeout(() => el.remove(), 2350);
}

/* ---------- 录音本地留存（IndexedDB，仅存本机，不上传） ---------- */
const AudioDB = {
  db: null,
  async open() {
    if (this.db) return this.db;
    if (typeof indexedDB === 'undefined') return null;
    return new Promise(resolve => {
      try {
        const req = indexedDB.open('say_something_audio', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('audio')) db.createObjectStore('audio', { keyPath: 'id' });
        };
        req.onsuccess = () => { this.db = req.result; resolve(this.db); };
        req.onerror = () => resolve(null);
      } catch (e) { resolve(null); }
    });
  },
  async put(rec) {
    const db = await this.open();
    if (!db) return false;
    return new Promise(resolve => {
      try {
        const tx = db.transaction('audio', 'readwrite');
        tx.objectStore('audio').put(rec);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (e) { resolve(false); }
    });
  },
  async get(id) {
    const db = await this.open();
    if (!db) return null;
    return new Promise(resolve => {
      try {
        const r = db.transaction('audio').objectStore('audio').get(id);
        r.onsuccess = () => resolve(r.result || null);
        r.onerror = () => resolve(null);
      } catch (e) { resolve(null); }
    });
  },
  async del(id) {
    const db = await this.open();
    if (!db) return;
    try {
      const tx = db.transaction('audio', 'readwrite');
      tx.objectStore('audio').delete(id);
    } catch (e) { /* ignore */ }
  },
  async clear() {
    const db = await this.open();
    if (!db) return;
    try {
      const tx = db.transaction('audio', 'readwrite');
      tx.objectStore('audio').clear();
    } catch (e) { /* ignore */ }
  }
};

function audioExt(mime) {
  if (!mime) return 'webm';
  if (mime.includes('mp4') || mime.includes('aac')) return 'm4a';
  if (mime.includes('ogg')) return 'ogg';
  if (mime.includes('wav')) return 'wav';
  return 'webm';
}

async function mountAudio(sessionId, slotId) {
  const slot = document.getElementById(slotId);
  if (!slot) return;
  const rec = await AudioDB.get(sessionId);
  if (!rec || !rec.blob) {
    slot.innerHTML = '<div class="small muted">这次没有保留录音（可能浏览器不支持，或已被删除）。</div>';
    return;
  }
  const url = URL.createObjectURL(rec.blob);
  const ext = audioExt(rec.mime);
  slot.innerHTML = `
    <audio controls preload="metadata" src="${url}" style="width:100%;margin-top:2px"></audio>
    <div class="row" style="margin-top:8px;gap:8px">
      <a class="btn btn-sm" href="${url}" download="say-something-${sessionId}.${ext}">下载录音</a>
      <button class="btn btn-sm btn-danger" data-act="del-audio" data-id="${sessionId}" data-slot="${slotId}">删除这段录音</button>
      <span class="small muted">录音只存在这台设备的浏览器里，不会上传</span>
    </div>`;
}

const STORE_KEY = 'say_something_demo_v2';
const defaultState = () => ({
  version: 2,
  sessions: [],   // 表达记录
  words: [],      // 词群与句式库
  timeLogs: [],   // 时长记录 { id, date, type: 'speaking'|'vocab', sec, label }
  prefs: { seeded: false }
});

let state = loadState();

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return defaultState();
    const s = JSON.parse(raw);
    return Object.assign(defaultState(), s, { prefs: Object.assign(defaultState().prefs, s.prefs || {}) });
  } catch (e) {
    console.warn('读取本地数据失败', e);
    return defaultState();
  }
}
function saveState() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch (e) {
    toast('本地存储写入失败（可能空间已满）');
  }
}

/* ---------- 静态内容：Storytelling Guide（只显示英文） ---------- */
const GUIDE = [
  { name: 'Opening', q: "What's the story about? Why does it matter?" },
  { name: 'Background', q: "What's the context? Who was involved?" },
  { name: 'Development', q: 'What happened next?' },
  { name: 'Conflict', q: 'What was challenging, unexpected, or different?' },
  { name: 'Highlight', q: 'What was the most memorable moment?' },
  { name: 'Ending', q: 'How did it end? What do you think about it?' }
];

/* ---------- 静态内容：备用话题库（只保留 4 类，简洁提醒用） ---------- */
const TOPICS = [
  { group: 'Art', items: ['Classical Music', 'My Favorite Song', 'A Book I Recently Read', 'A Movie Worth Watching'] },
  { group: 'Life', items: ['My Coffee Routine', 'A Perfect Weekend', 'My Favorite Food', 'My Favorite Sport'] },
  { group: 'Growth', items: ['Someone I Find Interesting', 'My Year in Review', 'A Strange Fact'] },
  { group: 'Work', items: ['My Dream Job', 'An Interesting Career', 'A City I Want to Visit'] }
];

/* ---------- 内置词群库（演示版规则匹配用） ---------- */
const CLUSTER_LIB = [
  { key: 'wind-down', title: 'Wind Down', zh: '结束忙碌，慢慢放松下来', items: [{ en: 'wind down', zh: '放松下来' }, { en: 'unwind', zh: '卸下疲惫' }, { en: 'take it easy', zh: '别紧张，放轻松' }, { en: 'at a slow pace', zh: '慢节奏地' }], example: 'After a long day, I like to wind down with a cup of tea.', keywords: ['relax', 'tired', 'evening', 'coffee', 'tea', 'weekend', 'sleep', 'rest', 'calm'] , theme: 'daily' },
  { key: 'new-hobby', title: 'Pick Up a New Hobby', zh: '开始并坚持一项新爱好', items: [{ en: 'take up', zh: '开始学（爱好）' }, { en: 'get into', zh: '迷上，对…产生兴趣' }, { en: 'give it a try', zh: '试一试' }, { en: 'stick with it', zh: '坚持下去' }], example: 'I decided to take up badminton last year and I am really getting into it.', keywords: ['hobby', 'badminton', 'learn', 'practice', 'sport', 'try', 'guitar', 'paint', 'cook'] , theme: 'daily' },
  { key: 'page-turner', title: 'A Real Page-Turner', zh: '引人入胜、让人放不下的书或电影', items: [{ en: 'page-turner', zh: '引人入胜的书' }, { en: "can't put it down", zh: '爱不释手' }, { en: 'get hooked', zh: '被吸引住' }, { en: 'plot twist', zh: '情节反转' }], example: "The book was such a page-turner that I couldn't put it down.", keywords: ['book', 'read', 'novel', 'story', 'movie', 'film', 'watch', 'author', 'chapter'] , theme: 'art' },
  { key: 'hit-road', title: 'Hit the Road', zh: '出发上路，去探索一座城市', items: [{ en: 'hit the road', zh: '出发上路' }, { en: 'off the beaten path', zh: '小众路线' }, { en: 'soak up the atmosphere', zh: '沉浸在氛围里' }, { en: 'a must-see', zh: '必看之地' }], example: 'We hit the road early and explored a few places off the beaten path.', keywords: ['travel', 'city', 'visit', 'trip', 'journey', 'abroad', 'tour', 'country', 'place'] , theme: 'travel' },
  { key: 'comfort-food', title: 'Comfort Food', zh: '治愈人心的食物', items: [{ en: 'comfort food', zh: '治愈食物' }, { en: 'crave', zh: '特别想吃，嘴馋' }, { en: 'home-cooked', zh: '家常做的' }, { en: 'treat yourself', zh: '犒劳自己' }], example: 'Nothing beats home-cooked comfort food after a stressful week.', keywords: ['food', 'eat', 'cook', 'restaurant', 'meal', 'dinner', 'lunch', 'breakfast', 'dish', 'taste', 'delicious'] , theme: 'food' },
  { key: 'in-zone', title: 'In the Zone', zh: '运动时进入最佳状态', items: [{ en: 'in the zone', zh: '状态极佳' }, { en: 'warm up', zh: '热身' }, { en: 'push yourself', zh: '逼自己一把' }, { en: 'work up a sweat', zh: '出汗' }], example: 'Once I warm up, I feel completely in the zone.', keywords: ['run', 'gym', 'exercise', 'badminton', 'basketball', 'football', 'play', 'training', 'workout', 'sport'] , theme: 'sport' },
  { key: 'bounce-back', title: 'Bounce Back', zh: '遇到挫折后重新振作', items: [{ en: 'bounce back', zh: '振作起来' }, { en: 'go through a rough patch', zh: '经历低谷' }, { en: 'keep going', zh: '继续坚持' }, { en: 'learn the hard way', zh: '吃了苦头才学会' }], example: 'It took me a while to bounce back, but I kept going.', keywords: ['hard', 'difficult', 'challenge', 'fail', 'mistake', 'struggle', 'overcome', 'problem', 'tough', 'give up'] , theme: 'growth' },
  { key: 'same-page', title: 'On the Same Page', zh: '与人相处融洽、想法一致', items: [{ en: 'on the same page', zh: '想法一致' }, { en: 'see eye to eye', zh: '意见一致' }, { en: 'have a lot in common', zh: '有很多共同点' }, { en: 'get along with', zh: '与…相处融洽' }], example: "My best friend and I have a lot in common, so we get along really well.", keywords: ['friend', 'people', 'person', 'colleague', 'family', 'interesting', 'talk', 'together', 'classmate'] , theme: 'people' },
  { key: 'comfort-zone', title: 'Step Out of Your Comfort Zone', zh: '走出舒适区，挑战自己', items: [{ en: 'comfort zone', zh: '舒适区' }, { en: 'challenge yourself', zh: '挑战自己' }, { en: 'grow as a person', zh: '个人成长' }, { en: 'a turning point', zh: '转折点' }], example: 'Speaking in public was a turning point that pushed me to grow as a person.', keywords: ['change', 'grow', 'growth', 'new', 'year', 'goal', 'dream', 'future', 'challenge', 'afraid'] , theme: 'growth' },
  { key: 'blessing', title: 'A Blessing in Disguise', zh: '看似坏事，结果却不错', items: [{ en: 'a blessing in disguise', zh: '塞翁失马' }, { en: 'look on the bright side', zh: '往好处看' }, { en: 'make the best of', zh: '充分利用' }, { en: 'turn out well', zh: '结果不错' }], example: 'Missing that train turned out to be a blessing in disguise.', keywords: ['lucky', 'unexpected', 'surprise', 'happen', 'chance', 'opportunity', 'accident'] , theme: 'growth' },
  { key: 'cup-of-tea', title: 'My Cup of Tea', zh: '表达喜欢或不喜欢', items: [{ en: 'my cup of tea', zh: '我喜欢的类型' }, { en: 'not my thing', zh: '不是我的菜' }, { en: 'appeal to me', zh: '吸引我' }, { en: 'be into', zh: '热衷于' }], example: 'Classical music is not really my cup of tea, but jazz really appeals to me.', keywords: ['like', 'love', 'enjoy', 'favorite', 'prefer', 'interest', 'hate', 'boring'] , theme: 'art' },
  { key: 'career', title: 'Land a Job', zh: '职业选择与工作状态', items: [{ en: 'land a job', zh: '拿到一份工作' }, { en: 'career path', zh: '职业道路' }, { en: 'work-life balance', zh: '工作与生活的平衡' }, { en: 'a dead-end job', zh: '没有发展的工作' }], example: 'I want a career path that gives me a healthy work-life balance.', keywords: ['job', 'work', 'career', 'office', 'company', 'boss', 'salary', 'interview', 'profession'] , theme: 'work' },
  { key: 'small-talk', title: 'Small Talk', zh: '闲聊与开启对话', items: [{ en: 'small talk', zh: '闲聊' }, { en: 'break the ice', zh: '打破僵局' }, { en: 'keep the conversation going', zh: '让对话继续' }, { en: 'a good listener', zh: '好的倾听者' }], example: 'A simple question about the weather is a great way to break the ice.', keywords: ['conversation', 'chat', 'speak', 'english', 'language', 'communicate', 'listen'] , theme: 'people' },
  { key: 'fresh-air', title: 'A Breath of Fresh Air', zh: '让人耳目一新、透口气', items: [{ en: 'a breath of fresh air', zh: '让人耳目一新' }, { en: 'clear my head', zh: '清空头脑' }, { en: 'get some fresh air', zh: '透透气' }, { en: 'recharge', zh: '充电，恢复精力' }], example: 'A short walk in the park always helps me clear my head.', keywords: ['walk', 'park', 'nature', 'weather', 'morning', 'outside', 'sun', 'rain', 'sky', 'trip'], theme: 'daily' }
];

/* ---------- 内置句式库 ---------- */
const PATTERN_LIB = [
  { key: 'reason', structure: 'The reason why ... is that ...', parts: ['现象 / 结果', '原因'], zh: '解释原因时比 because 更有层次', scene: '回答 Why 类问题、解释自己的选择', example: 'The reason why I love this song is that it reminds me of my childhood.', keywords: ['because', 'reason', 'why'] },
  { key: 'like-most', structure: 'What I like most about ... is ...', parts: ['对象', '最喜欢的一点'], zh: '把"我最喜欢的一点"提前强调', scene: '介绍一个地方、一本书、一份工作', example: 'What I like most about my hometown is the slow pace of life.', keywords: ['favorite', 'like', 'most', 'love'] },
  { key: 'used-to', structure: 'I used to ..., but now I ...', parts: ['过去的习惯', '现在的变化'], zh: '对比过去和现在，讲成长与变化', scene: '讲个人变化、成长经历', example: 'I used to be afraid of speaking English, but now I actually enjoy it.', keywords: ['used', 'now', 'change', 'before', 'anymore'] },
  { key: 'not-just', structure: "It's not just about ..., it's also about ...", parts: ['表面的事', '更深的意义'], zh: '从表面递进到更深的意义', scene: '观点表达、结尾升华', example: "Learning a language is not just about grammar, it's also about confidence.", keywords: ['about', 'also', 'more than', 'means'] },
  { key: 'the-more', structure: 'The more ..., the more ...', parts: ['条件变化', '随之而来的变化'], zh: '越…就越…', scene: '总结规律、鼓励自己', example: 'The more I practice, the more confident I feel.', keywords: ['more', 'practice', 'confident', 'better'] },
  { key: 'surprised', structure: 'What surprised me most was ...', parts: ['让你意外的事'], zh: '强调最意外的一点', scene: '讲故事、分享经历', example: 'What surprised me most was how friendly the local people were.', keywords: ['surprised', 'unexpected', 'amazing', 'shocked'] },
  { key: 'always-wanted', structure: "I've always wanted to ..., so ...", parts: ['愿望', '为此做的事'], zh: '把愿望和行动连起来', scene: '讲计划、兴趣、梦想', example: "I've always wanted to visit Kyoto, so I started saving money last year.", keywords: ['always', 'wanted', 'dream', 'hope', 'plan'] },
  { key: 'even-though', structure: 'Even though ..., I still ...', parts: ['不利的情况', '仍然做的事'], zh: '让步转折，表达坚持', scene: '讲困难中的坚持', example: 'Even though it was raining, I still went for a run.', keywords: ['although', 'though', 'still', 'but', 'even'] },
  { key: 'one-thing', structure: "One thing I've learned is that ...", parts: ['学到的道理'], zh: '总结感悟，收束表达', scene: '结尾总结、复盘', example: "One thing I've learned is that consistency matters more than talent.", keywords: ['learned', 'learn', 'lesson', 'realize', 'understand'] },
  { key: 'makes-me-feel', structure: 'It makes me feel ... when ...', parts: ['感受', '触发的情境'], zh: '把感受和具体情境连起来', scene: '表达情绪、分享喜好', example: 'It makes me feel relaxed when I listen to classical music.', keywords: ['feel', 'happy', 'relaxed', 'makes me', 'nervous', 'proud'] }
];

/* ---------- 每日金句模板（演示版按主题挑选） ---------- */
const QUOTE_THEMES = [
  { key: 'music', words: ['music', 'song', 'concert', 'piano', 'guitar', 'sing'], quotes: [
    { en: 'Music is how we say what words cannot carry.', zh: '音乐，是我们说出言语承载不了的东西的方式。' },
    { en: 'A song can bring back a whole chapter of your life.', zh: '一首歌，能把人生的整章回忆带回来。' } ] },
  { key: 'book', words: ['book', 'read', 'novel', 'story', 'movie', 'film'], quotes: [
    { en: 'Every story we love leaves a sentence inside us.', zh: '每个我们热爱的故事，都会在我们心里留下一句话。' },
    { en: 'A good book does not end; it keeps talking to you.', zh: '一本好书不会结束，它会一直和你对话。' } ] },
  { key: 'sport', words: ['sport', 'badminton', 'run', 'gym', 'exercise', 'basketball', 'football', 'play'], quotes: [
    { en: 'The body remembers every time you chose to show up.', zh: '身体会记得每一次你选择坚持到场。' },
    { en: 'Progress is built in the reps nobody claps for.', zh: '进步，藏在那些无人喝彩的重复里。' } ] },
  { key: 'travel', words: ['travel', 'city', 'visit', 'trip', 'country', 'place', 'journey'], quotes: [
    { en: 'A new place does not change you; it shows you who you already are.', zh: '新的地方不会改变你，它只是让你看见原本的自己。' },
    { en: 'The road teaches what the map never could.', zh: '道路教给我们的，地图从来教不会。' } ] },
  { key: 'food', words: ['food', 'eat', 'cook', 'coffee', 'meal', 'dinner', 'lunch', 'breakfast'], quotes: [
    { en: 'Some memories taste like home.', zh: '有些记忆，尝起来像家的味道。' },
    { en: 'A slow meal is a small way of loving the day.', zh: '慢慢吃一顿饭，是热爱这一天的微小方式。' } ] },
  { key: 'people', words: ['friend', 'people', 'family', 'person', 'colleague', 'classmate'], quotes: [
    { en: 'The people who listen well are the ones we remember.', zh: '认真倾听的人，才是我们记得的人。' },
    { en: 'Being understood is one of the quietest joys.', zh: '被理解，是最安静的一种快乐。' } ] },
  { key: 'work', words: ['job', 'work', 'career', 'office', 'company', 'dream job'], quotes: [
    { en: 'Work becomes a path when it points somewhere you care about.', zh: '当工作指向你在意的地方，它就成了道路。' },
    { en: 'A good career is built one honest day at a time.', zh: '好的职业，是一天一天认真过出来的。' } ] },
  { key: 'growth', words: ['learn', 'grow', 'change', 'challenge', 'try', 'year', 'goal', 'practice'], quotes: [
    { en: 'Small steps, repeated, become a voice of your own.', zh: '重复的小步，终会成为属于你自己的声音。' },
    { en: 'Growth is quiet until one day you hear it out loud.', zh: '成长总是安静的，直到某天你亲耳听见它。' } ] }
];
const QUOTE_FALLBACK = [
  { en: 'Every time you speak, you are giving your thoughts a clearer shape.', zh: '每一次开口，你都在让想法变得更清晰。' },
  { en: 'The story you tell today is a step toward the voice you are building.', zh: '今天讲出的故事，是你正在塑造的声音的一步。' }
];

/* =========================================================
   录音引擎：MediaRecorder + 计时 + 音量波形
   ========================================================= */
const Recorder = {
  mr: null, stream: null, chunks: [],
  state: 'idle',            // idle | recording | paused
  elapsedMs: 0, startedAt: 0, tickId: null,
  audioCtx: null, analyser: null, rafId: null, waveEl: null, data: null,
  onTick: null,
  onAutoStop: null,

  isSupported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  },

  async start(waveEl) {
    if (!this.isSupported()) throw new Error('unsupported');
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    const mime = candidates.find(m => window.MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) || '';
    this.chunks = [];
    this.mr = mime ? new MediaRecorder(this.stream, { mimeType: mime }) : new MediaRecorder(this.stream);
    this.mr.ondataavailable = e => { if (e.data && e.data.size > 0) this.chunks.push(e.data); };
    this.mr.start(1000);
    this.state = 'recording';
    this.elapsedMs = 0;
    this.startedAt = performance.now();
    this._tick();
    this._startWave(waveEl);
  },

  pause() {
    if (this.state !== 'recording') return;
    this.elapsedMs += performance.now() - this.startedAt;
    this.startedAt = 0;
    try { this.mr.pause(); } catch (e) { /* ignore */ }
    this.state = 'paused';
    this._stopWave();
  },

  resume() {
    if (this.state !== 'paused') return;
    try { this.mr.resume(); } catch (e) { /* ignore */ }
    this.startedAt = performance.now();
    this.state = 'recording';
    this._startWave(this.waveEl);
  },

  elapsed() {
    return (this.elapsedMs + (this.startedAt ? performance.now() - this.startedAt : 0)) / 1000;
  },

  _tick() {
    clearInterval(this.tickId);
    this.tickId = setInterval(() => {
      if (this.onTick) this.onTick(this.elapsed(), this.state);
    }, 200);
  },

  stop() {
    return new Promise(resolve => {
      if (this.state === 'idle' || !this.mr) { resolve(null); return; }
      if (this.startedAt) { this.elapsedMs += performance.now() - this.startedAt; this.startedAt = 0; }
      const totalSec = this.elapsedMs / 1000;
      const mr = this.mr;
      this.state = 'idle';
      clearInterval(this.tickId); this.tickId = null;
      this._stopWave();
      mr.onstop = () => {
        const type = mr.mimeType || 'audio/webm';
        const blob = new Blob(this.chunks, { type });
        this._cleanup();
        resolve({ blob, durationSec: totalSec, mime: type });
      };
      try { if (mr.state !== 'inactive') mr.stop(); else mr.onstop(); } catch (e) { this._cleanup(); resolve({ blob: new Blob(this.chunks, { type: 'audio/webm' }), durationSec: totalSec, mime: 'audio/webm' }); }
    });
  },

  cancel() {
    try { if (this.mr && this.mr.state !== 'inactive') { this.mr.onstop = null; this.mr.stop(); } } catch (e) { /* ignore */ }
    this.state = 'idle'; this.startedAt = 0; this.elapsedMs = 0;
    clearInterval(this.tickId); this.tickId = null;
    this._stopWave();
    this._cleanup();
  },

  _cleanup() {
    try { this.stream && this.stream.getTracks().forEach(t => t.stop()); } catch (e) { /* ignore */ }
    this.stream = null; this.mr = null;
  },

  _startWave(waveEl) {
    this.waveEl = waveEl;
    if (!waveEl || !this.stream) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!this.audioCtx) this.audioCtx = new AC();
      if (this.audioCtx.state === 'suspended') this.audioCtx.resume();
      const src = this.audioCtx.createMediaStreamSource(this.stream);
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 128;
      this.analyser.smoothingTimeConstant = 0.75;
      src.connect(this.analyser);
      this.data = new Uint8Array(this.analyser.frequencyBinCount);
      waveEl.classList.add('active');
      const bars = $$('i', waveEl);
      const loop = () => {
        if (this.state !== 'recording' || !this.analyser) return;
        this.analyser.getByteFrequencyData(this.data);
        bars.forEach((b, i) => {
          const v = this.data[i % this.data.length] / 255;
          b.style.height = Math.max(4, Math.round(v * 30)) + 'px';
        });
        this.rafId = requestAnimationFrame(loop);
      };
      loop();
    } catch (e) { console.warn('波形不可用', e); }
  },

  _stopWave() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    if (this.waveEl) {
      this.waveEl.classList.remove('active');
      $$('i', this.waveEl).forEach(b => { b.style.height = '4px'; });
    }
    this.analyser = null;
  }
};

/* =========================================================
   浏览器语音识别（实时转写）
   ========================================================= */
const SpeechIn = {
  Ctor: window.SpeechRecognition || window.webkitSpeechRecognition,
  supported: !!(window.SpeechRecognition || window.webkitSpeechRecognition),
  rec: null, active: false, finalText: '', interim: '', error: '',
  onUpdate: null,

  start() {
    if (!this.supported) return;
    this.active = true;
    this._spawn();
  },
  _spawn() {
    if (!this.active) return;
    try {
      const r = new this.Ctor();
      r.lang = 'en-US';
      r.continuous = true;
      r.interimResults = true;
      r.maxAlternatives = 1;
      r.onresult = ev => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const res = ev.results[i];
          if (res.isFinal) {
            const t = res[0].transcript.trim();
            if (t) this.finalText = (this.finalText ? this.finalText + ' ' : '') + t;
          } else {
            interim += res[0].transcript;
          }
        }
        this.interim = interim;
        this.onUpdate && this.onUpdate(this.finalText, this.interim);
      };
      r.onerror = ev => {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          this.error = '麦克风或语音识别权限被拒绝';
          this.active = false;
        } else if (ev.error === 'network') {
          this.error = '语音识别需要联网（演示版使用浏览器识别）';
        }
      };
      r.onend = () => {
        if (this.active) setTimeout(() => { if (this.active) this._spawn(); }, 250);
      };
      this.rec = r;
      r.start();
    } catch (e) {
      console.warn('语音识别启动失败', e);
    }
  },
  pause() {
    this.active = false;
    try { this.rec && this.rec.stop(); } catch (e) { /* ignore */ }
    this.rec = null;
  },
  stop() {
    this.pause();
    this.interim = '';
  },
  reset() {
    this.finalText = ''; this.interim = ''; this.error = '';
  }
};

/* =========================================================
   朗读（浏览器 TTS）
   ========================================================= */
let ttsVoices = [];
function refreshVoices() {
  try { ttsVoices = window.speechSynthesis ? speechSynthesis.getVoices() : []; } catch (e) { ttsVoices = []; }
}
if (window.speechSynthesis) {
  refreshVoices();
  speechSynthesis.onvoiceschanged = refreshVoices;
}
function pickVoice() {
  if (!ttsVoices.length) refreshVoices();
  const en = ttsVoices.filter(v => /^en[-_]/i.test(v.lang));
  const prefer = ['Google US English', 'Samantha', 'Microsoft Aria', 'Microsoft Jenny', 'Microsoft Guy', 'Daniel', 'Alex'];
  for (const name of prefer) {
    const hit = en.find(v => v.name.includes(name));
    if (hit) return hit;
  }
  return en.find(v => /en-US/i.test(v.lang)) || en[0] || null;
}
function playSpeech(text, rate = 1) {
  if (!window.speechSynthesis) { toast('当前浏览器不支持语音朗读'); return; }
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';
    u.rate = rate;
    const v = pickVoice();
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  } catch (e) { toast('朗读失败'); }
}

/* =========================================================
   音频特征分析（真实录音 → 演示版评分）
   ========================================================= */
function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = clamp(Math.round((sorted.length - 1) * p), 0, sorted.length - 1);
  return sorted[idx];
}

async function analyzeAudio(blob, transcript) {
  if (!blob || blob.size === 0) return { error: 'empty' };
  let buf;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return { error: 'unsupported' };
  const ctx = new AC();
  try {
    const ab = await blob.arrayBuffer();
    buf = await ctx.decodeAudioData(ab.slice(0));
  } catch (e) {
    try { ctx.close(); } catch (e2) { /* ignore */ }
    return { error: 'decode' };
  }
  try { ctx.close(); } catch (e) { /* ignore */ }

  const duration = buf.duration;
  if (duration < 3) return { error: 'too-short' };

  // 合并声道 + 简单降采样到约 16k
  const ch0 = buf.getChannelData(0);
  const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
  const step = Math.max(1, Math.floor(buf.sampleRate / 16000));
  const len = Math.floor(ch0.length / step);
  const sig = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const j = i * step;
    sig[i] = ch1 ? (ch0[j] + ch1[j]) / 2 : ch0[j];
  }
  const sr = buf.sampleRate / step;
  const frameSize = Math.round(sr * 0.05); // 50ms
  const frames = Math.floor(len / frameSize);
  if (frames < 10) return { error: 'too-short' };

  const rms = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const base = f * frameSize;
    for (let i = 0; i < frameSize; i++) { const v = sig[base + i]; sum += v * v; }
    rms[f] = Math.sqrt(sum / frameSize);
  }
  const sorted = Array.from(rms).sort((a, b) => a - b);
  const maxRms = sorted[sorted.length - 1] || 0.0001;
  const noiseFloor = percentile(sorted, 0.15);
  const threshold = Math.max(noiseFloor * 2.2, maxRms * 0.08, 0.003);

  const speech = Array.from(rms, v => v > threshold);
  let speechFrames = 0, sumSpeech = 0, clipFrames = 0;
  for (let f = 0; f < frames; f++) {
    if (speech[f]) { speechFrames++; sumSpeech += rms[f]; }
    if (rms[f] > 0.92) clipFrames++;
  }
  if (speechFrames < 5) return { error: 'silent' };
  const meanSpeech = sumSpeech / speechFrames;

  // 语音段与停顿
  const runs = [];
  let start = -1;
  for (let f = 0; f <= frames; f++) {
    if (f < frames && speech[f]) { if (start < 0) start = f; }
    else if (start >= 0) { runs.push([start, f - 1]); start = -1; }
  }
  const pauses = [];
  for (let i = 1; i < runs.length; i++) {
    const gap = (runs[i][0] - runs[i - 1][1] - 1) * 0.05;
    if (gap >= 0.35) pauses.push(gap);
  }
  const longestPause = pauses.length ? Math.max(...pauses) : 0;
  const pauseTotal = pauses.reduce((a, b) => a + b, 0);
  const speechRatio = (speechFrames * 0.05) / duration;
  const pausesPerMin = pauses.length / Math.max(duration / 60, 0.25);

  // 能量变化系数
  let varSum = 0;
  for (let f = 0; f < frames; f++) if (speech[f]) varSum += Math.pow(rms[f] - meanSpeech, 2);
  const stdEnergy = Math.sqrt(varSum / speechFrames);
  const cv = stdEnergy / Math.max(meanSpeech, 1e-6);

  // 音高（自相关）估算
  const pitchFrames = [];
  const voicedIdx = [];
  for (let f = 0; f < frames; f++) if (speech[f] && rms[f] > threshold * 1.15) voicedIdx.push(f);
  const stride = Math.max(1, Math.floor(voicedIdx.length / 90));
  for (let k = 0; k < voicedIdx.length; k += stride) {
    const f = voicedIdx[k];
    const base = f * frameSize;
    const seg = sig.subarray(base, base + frameSize);
    const minLag = Math.floor(sr / 350), maxLag = Math.min(Math.floor(sr / 70), frameSize - 2);
    let bestLag = 0, bestVal = 0, energy = 0;
    for (let i = 0; i < frameSize; i++) energy += seg[i] * seg[i];
    if (energy < 1e-7) continue;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let acc = 0;
      for (let i = 0; i + lag < frameSize; i++) acc += seg[i] * seg[i + lag];
      const val = acc / energy;
      if (val > bestVal) { bestVal = val; bestLag = lag; }
    }
    if (bestVal > 0.5 && bestLag > 0) pitchFrames.push(sr / bestLag);
  }
  let f0Median = null, semitoneStd = null;
  if (pitchFrames.length >= 6) {
    const sortedF = pitchFrames.slice().sort((a, b) => a - b);
    f0Median = sortedF[Math.floor(sortedF.length / 2)];
    // 过滤明显跳八度的点
    const clean = pitchFrames.filter(f => f > f0Median / 1.8 && f < f0Median * 1.8);
    const semis = clean.map(f => 12 * Math.log2(f / f0Median));
    const mean = semis.reduce((a, b) => a + b, 0) / semis.length;
    semitoneStd = Math.sqrt(semis.reduce((a, b) => a + (b - mean) * (b - mean), 0) / semis.length);
  }

  const clipRatio = clipFrames / frames;
  const noiseToSpeech = noiseFloor / Math.max(meanSpeech, 1e-6);
  const ratioMean = meanSpeech / maxRms;

  const clarity = Math.round(clamp(50 + 40 * ratioMean - 30 * clipRatio - 25 * noiseToSpeech, 25, 98));
  const fluency = Math.round(clamp(45 + 45 * clamp(speechRatio / 0.72, 0, 1) - 6 * pausesPerMin - 4 * Math.min(longestPause, 4), 25, 97));
  const intonation = semitoneStd != null ? Math.round(clamp(45 + 9 * semitoneStd, 30, 95)) : null;
  const stress = semitoneStd != null
    ? Math.round(clamp(40 + 35 * clamp((cv - 0.25) / 0.45, 0, 1) + 25 * clamp((semitoneStd - 1) / 4, 0, 1), 30, 95))
    : Math.round(clamp(45 + 50 * clamp((cv - 0.25) / 0.5, 0, 1), 30, 90));
  const pronunciation = Math.round(clamp(0.45 * clarity + 0.3 * fluency + 0.25 * (intonation != null ? intonation : stress), 25, 96));
  const dims = { pronunciation, stress, intonation, fluency, clarity };
  let wSum = 0, total = 0;
  const weights = { pronunciation: 0.35, stress: 0.15, intonation: 0.15, fluency: 0.2, clarity: 0.15 };
  for (const k in weights) {
    if (dims[k] == null) continue;
    total += dims[k] * weights[k]; wSum += weights[k];
  }
  const overall = Math.round(total / wSum);

  // 需要关注的单词（规则筛选，非音素评分）
  const tokens = [];
  const seen = new Set();
  (transcript || '').replace(/[A-Za-z][A-Za-z'-]*/g, w => { const k = w.toLowerCase(); if (!seen.has(k)) { seen.add(k); tokens.push(w); } return w; });
  const tricky = [];
  for (const w of tokens) {
    const lw = w.toLowerCase();
    let hint = '';
    if (/th/.test(lw)) hint = 'th：舌尖轻触上下齿之间，再送气';
    else if (lw.endsWith('l')) hint = '词尾 l：舌尖抵住上齿龈，不要吞掉';
    else if (/r/.test(lw) && !/^[a-z]*r[aeiou]/.test(lw)) hint = 'r：舌尖微卷，不要碰到上颚';
    else if (/v/.test(lw)) hint = 'v：上齿轻咬下唇，注意和 w 区分';
    else if (lw.length >= 9) hint = '长单词：先找到重读音节，再读完整';
    if (hint) tricky.push({ word: w, hint, weight: (lw.length >= 9 ? 2 : 1) + (/th|v/.test(lw) ? 1 : 0) });
  }
  tricky.sort((a, b) => b.weight - a.weight);
  const words = tricky.slice(0, 4).map(({ word, hint }) => ({ word, hint }));

  // 需要关注的句子（规则筛选）
  const sents = (transcript || '').split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
  const sentences = sents
    .filter(s => s.split(/\s+/).length >= 10)
    .sort((a, b) => b.split(/\s+/).length - a.split(/\s+/).length)
    .slice(0, 2)
    .map(s => ({ text: s, hint: s.includes(',') ? '句子较长：在逗号处稍作停顿，句尾降调收住' : '句子较长：按意群分成 2–3 段来说，更自然' }));

  // 练习建议
  const tips = [];
  const lowest = Object.entries({ clarity, fluency, stress }).sort((a, b) => a[1] - b[1]);
  if (fluency < 72) tips.push('减少长停顿：卡住时用 well / I mean / let me think 把句子接起来。');
  if (clarity < 75) tips.push('录音时离麦克风 20–30 厘米，保持音量稳定，会明显更清晰。');
  if (intonation != null && intonation < 65) tips.push('语调偏平：在关键词上加重音，陈述句句尾略降、疑问句句尾上扬。');
  if (stress < 68) tips.push('重音：重读名词、动词、形容词，弱读冠词、介词和 be 动词。');
  if (!tips.length) tips.push('整体节奏不错：试着把长句拆成意群，保持自然的停顿。');

  return {
    overall,
    dims,
    words,
    sentences,
    tips,
    meta: {
      durationSec: Math.round(duration),
      speechRatio: Math.round(speechRatio * 100),
      pauseCount: pauses.length,
      longestPause: Math.round(longestPause * 10) / 10,
      f0Median: f0Median ? Math.round(f0Median) : null,
      engine: 'demo-heuristic',
      createdAt: new Date().toISOString()
    }
  };
}

/* =========================================================
   每日学习：词群 / 句式 / 金句（演示版规则匹配）
   ========================================================= */
const SIGNALS = {
  reason: /the reason (why|i|that).{0,60}(is|was) that/i,
  'like-most': /what i (like|love) most/i,
  'used-to': /\bused to\b.{0,80}\b(but|now)\b/i,
  'not-just': /not just about.{0,80}(also|but)/i,
  'the-more': /the more\b.{1,60}\bthe more\b/i,
  surprised: /what surprised me (most )?was/i,
  'always-wanted': /(always|have|'ve) wanted to/i,
  'even-though': /even though\b/i,
  'one-thing': /one thing.{0,30}learned/i,
  'makes-me-feel': /makes me feel\b.{0,40}\bwhen\b/i
};

const STOP_WORDS = new Set(['the', 'a', 'an', 'and', 'or', 'but', 'so', 'because', 'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'my', 'your', 'his', 'her', 'its', 'our', 'their', 'is', 'am', 'are', 'was', 'were', 'be', 'been', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'that', 'this', 'there', 'have', 'has', 'had', 'do', 'does', 'did', 'not', 'very', 'really', 'just', 'like', 'as', 'if', 'when', 'then', 'than', 'can', 'could', 'will', 'would', 'should', 'about', 'from', 'up', 'out', 'get', 'got']);

function wordsOf(text) {
  return (String(text || '').toLowerCase().match(/[a-z][a-z'-]*/g) || []);
}
function splitSentences(text) {
  return String(text || '').replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
}
function keywordHits(text, keywords) {
  const low = ' ' + String(text || '').toLowerCase().replace(/[^a-z\s']/g, ' ') + ' ';
  let hits = 0;
  for (const k of keywords) {
    const kk = k.toLowerCase();
    if (kk.includes(' ')) { if (low.includes(kk)) hits++; }
    else if (new RegExp('\\b' + kk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').test(low)) hits++;
  }
  return hits;
}
function exampleFromUser(text, keywords) {
  const sents = splitSentences(text);
  const hit = sents.find(s => keywordHits(s, keywords) > 0);
  if (!hit) return '';
  return hit.length > 150 ? hit.slice(0, 147).trim() + '…' : hit;
}

/* =========================================================
   修改建议（本地规则引擎）
   在用户原话基础上给出：错误修正 + 表达升级 + 口语填充词清理
   ========================================================= */
const FIX_RULES = [
  ['I very like', 'I really like', 'very 不能直接修饰动词，用 really'],
  ['I very enjoy', 'I really enjoy', 'very 不能直接修饰动词，用 really'],
  ['I very want', 'I really want', 'very 不能直接修饰动词，用 really'],
  ['I am agree', 'I agree', 'agree 本身是动词，不加 be'],
  ['I am very agree', 'I totally agree', 'agree 前不加 be'],
  ['discuss about', 'discuss', 'discuss 后面不加 about'],
  ['explain me', 'explain to me', 'explain 后面接 to + 人'],
  ['according to me', 'in my opinion', 'according to 不用于自己'],
  ['more better', 'better', '比较级不叠加'],
  ['most best', 'the best', '最高级不叠加'],
  ['informations', 'information', 'information 是不可数名词'],
  ['advices', 'advice', 'advice 是不可数名词'],
  ['peoples', 'people', 'people 本身就是复数'],
  ['I have went', 'I have gone', 'have 后面接过去分词'],
  ['I have saw', 'I have seen', 'have 后面接过去分词'],
  ["I've went", "I've gone", 'have 后面接过去分词'],
  ["didn't went", "didn't go", 'did 后面接动词原形'],
  ["don't went", "don't go", 'do 后面接动词原形'],
  ["didn't saw", "didn't see", 'did 后面接动词原形'],
  ['in the other hand', 'on the other hand', '固定搭配是 on the other hand'],
  ['on other hand', 'on the other hand', '固定搭配是 on the other hand'],
  ['make a photo', 'take a photo', '拍照用 take a photo'],
  ['do a mistake', 'make a mistake', '犯错用 make a mistake'],
  ['do mistakes', 'make mistakes', '犯错用 make mistakes'],
  ['listen music', 'listen to music', 'listen 后面接 to'],
  ['married with', 'married to', '结婚用 married to'],
  ['depend of', 'depend on', 'depend 后面接 on'],
  ['in nowadays', 'nowadays', 'nowadays 本身是副词'],
  ['how to say', 'how do you say', '提问用 how do you say'],
  ["I'm boring", "I'm bored", 'bored 指"我感到无聊"，boring 指"让人无聊"'],
  ['I am boring', 'I am bored', 'bored 指"我感到无聊"，boring 指"让人无聊"'],
  ['I feel boring', 'I feel bored', 'bored 指"我感到无聊"'],
  ['very tired', 'exhausted', '换一个更具体的词，比 very tired 更有画面感'],
  ['very good', 'great', 'great 比 very good 更自然'],
  ['very bad', 'terrible', 'terrible 比 very bad 更有力度'],
  ['very big', 'huge', 'huge 比 very big 更具体'],
  ['very small', 'tiny', 'tiny 比 very small 更具体'],
  ['very happy', 'delighted', 'delighted 比 very happy 更有层次'],
  ['very important', 'crucial', 'crucial 比 very important 更精准'],
  ['very interesting', 'fascinating', 'fascinating 比 very interesting 更生动'],
  ['very difficult', 'tough', 'tough 在口语里更常用'],
  ['very busy', 'swamped', 'swamped 是更地道的"忙翻了"'],
  ['a lot of things', 'a lot', 'a lot of things 偏啰嗦，可直接说 a lot']
];

function rewriteText(input) {
  let t = String(input || '').replace(/\s+/g, ' ').trim();
  if (!t) return { corrected: '', changes: [], stats: { fixed: 0, upgraded: 0, cleaned: 0 } };
  const changes = [];

  // 1) 填充词
  const beforeFill = t;
  t = t.replace(/\b(um|uh|erm|hmm|ah)\b[,\s]*/gi, ' ');
  t = t.replace(/\byou know\b[,\s]*/gi, ' ');
  t = t.replace(/\s{2,}/g, ' ');
  if (t !== beforeFill) {
    changes.push({ kind: 'clean', before: (beforeFill.match(/\b(um|uh|erm|hmm|ah|you know)\b/i) || [''])[0] || '填充词', after: '（去掉）', reason: '去掉口头填充词，句子更干净、更自信' });
  }

  // 2) 重复词
  const beforeDup = t;
  t = t.replace(/\b([a-zA-Z']+)\s+\1\b/gi, '$1');
  if (t !== beforeDup) {
    const m = beforeDup.match(/\b([a-zA-Z']+)\s+\1\b/i);
    changes.push({ kind: 'clean', before: m ? m[0] : '', after: m ? m[1] : '', reason: '同一个词连着说了两次，去掉一个' });
  }

  // 3) 规则修正
  for (const [from, to, reason] of FIX_RULES) {
    const re = new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'gi');
    if (!re.test(t)) continue;
    re.lastIndex = 0;
    t = t.replace(re, to);
    const isUpgrade = /exhausted|great|terrible|huge|tiny|delighted|crucial|fascinating|tough|swamped/.test(to);
    if (!changes.some(c => c.before.toLowerCase() === from.toLowerCase())) {
      changes.push({ kind: isUpgrade ? 'upgrade' : 'error', before: from, after: to, reason });
    }
  }

  // 4) a / an
  t = t.replace(/\ba\s+([aeiou])/gi, (m0, v) => (m0[0] === 'A' ? 'An ' : 'an ') + v);
  t = t.replace(/\ban\s+([bcdfgjklmnpqrstvwxyz])/gi, (m0, v) => (m0[0] === 'A' ? 'A ' : 'a ') + v);

  // 5) 句首大写 + 句末标点
  const sents = t.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
  const fixed = sents.map(s => {
    let x = s.charAt(0).toUpperCase() + s.slice(1);
    if (!/[.!?]$/.test(x)) x += '.';
    // 单独的小写 i
    x = x.replace(/\bi\b/g, 'I');
    return x;
  });
  if (fixed.length && fixed.join(' ') !== t) {
    if (!changes.some(c => c.kind === 'clean' && c.before === '大小写')) {
      changes.push({ kind: 'clean', before: '首字母 / 标点 / I 的大小写', after: '已修正', reason: '句首大写、句末加标点，第一人称 I 永远大写' });
    }
  }
  t = fixed.join(' ');

  const stats = {
    fixed: changes.filter(c => c.kind === 'error').length,
    upgraded: changes.filter(c => c.kind === 'upgrade').length,
    cleaned: changes.filter(c => c.kind === 'clean').length
  };
  return { corrected: t, changes, stats };
}

/* ---------- 从用户原文里直接提取的表达 ---------- */
const PHRASE_BANK = [
  { en: 'take up', zh: '开始学（爱好）' }, { en: 'get into', zh: '迷上，对…产生兴趣' },
  { en: 'give it a try', zh: '试一试' }, { en: 'stick with it', zh: '坚持下去' },
  { en: 'wind down', zh: '放松下来' }, { en: 'take it easy', zh: '别紧张，放轻松' },
  { en: 'unwind', zh: '卸下疲惫' }, { en: 'slow pace of life', zh: '慢节奏的生活' },
  { en: 'comfort food', zh: '治愈食物' }, { en: 'home-cooked', zh: '家常做的' },
  { en: 'crave', zh: '特别想吃，嘴馋' }, { en: 'treat yourself', zh: '犒劳自己' },
  { en: 'page-turner', zh: '引人入胜的书' }, { en: "can't put it down", zh: '爱不释手' },
  { en: 'plot twist', zh: '情节反转' }, { en: 'get hooked', zh: '被吸引住' },
  { en: 'hit the road', zh: '出发上路' }, { en: 'off the beaten path', zh: '小众路线' },
  { en: 'must-see', zh: '必看之地' }, { en: 'in the zone', zh: '状态极佳' },
  { en: 'warm up', zh: '热身' }, { en: 'push yourself', zh: '逼自己一把' },
  { en: 'bounce back', zh: '振作起来' }, { en: 'keep going', zh: '继续坚持' },
  { en: 'on the same page', zh: '想法一致' }, { en: 'see eye to eye', zh: '意见一致' },
  { en: 'have a lot in common', zh: '有很多共同点' }, { en: 'get along with', zh: '与…相处融洽' },
  { en: 'comfort zone', zh: '舒适区' }, { en: 'a turning point', zh: '转折点' },
  { en: 'a blessing in disguise', zh: '塞翁失马' }, { en: 'look on the bright side', zh: '往好处看' },
  { en: 'my cup of tea', zh: '我喜欢的类型' }, { en: 'not my thing', zh: '不是我的菜' },
  { en: 'work-life balance', zh: '工作与生活的平衡' }, { en: 'career path', zh: '职业道路' },
  { en: 'land a job', zh: '拿到一份工作' }, { en: 'small talk', zh: '闲聊' },
  { en: 'break the ice', zh: '打破僵局' }, { en: 'a good listener', zh: '好的倾听者' },
  { en: 'a breath of fresh air', zh: '让人耳目一新' }, { en: 'clear my head', zh: '清空头脑' },
  { en: 'recharge', zh: '充电，恢复精力' }, { en: 'look forward to', zh: '期待' },
  { en: 'come up with', zh: '想出（主意）' }, { en: 'deal with', zh: '处理，应对' },
  { en: 'figure out', zh: '弄清楚' }, { en: 'keep up with', zh: '跟上' },
  { en: 'spend time on', zh: '把时间花在…' }, { en: 'be into', zh: '热衷于' }
];

function extractUserPhrases(text) {
  const raw = String(text || '');
  const low = ' ' + raw.toLowerCase().replace(/[^a-z\s'-]/g, ' ') + ' ';
  const sents = splitSentences(raw);
  const out = [];
  for (const p of PHRASE_BANK) {
    const needle = p.en.toLowerCase();
    const re = new RegExp('\\b' + needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b');
    if (!re.test(low)) continue;
    const sent = sents.find(s => re.test(s.toLowerCase())) || '';
    out.push({ en: p.en, zh: p.zh, sentence: sent.length > 150 ? sent.slice(0, 147) + '…' : sent });
  }
  return out;
}

function scoreCluster(text, c) {
  const low = String(text || '').toLowerCase();
  const usedItems = c.items.filter(it => low.includes(it.en.toLowerCase())).map(it => it.en);
  const score = keywordHits(text, c.keywords) * 2 + usedItems.length * 4;
  let evidence = '';
  if (usedItems.length) {
    evidence = splitSentences(text).find(s => usedItems.some(it => s.toLowerCase().includes(it.toLowerCase()))) || '';
  } else if (score > 0) {
    evidence = exampleFromUser(text, c.keywords);
  }
  return { score, usedItems, evidence };
}

/* ---------- 话题推断：让兜底词群也贴近你说的内容 ---------- */
const THEME_KEYWORDS = {
  art: ['music', 'song', 'concert', 'piano', 'guitar', 'sing', 'book', 'novel', 'read', 'movie', 'film', 'author', 'story', 'classical', 'art', 'painting', 'poem'],
  food: ['food', 'eat', 'cook', 'coffee', 'tea', 'meal', 'dinner', 'lunch', 'breakfast', 'restaurant', 'dish', 'taste', 'delicious', 'recipe', 'noodle', 'rice'],
  sport: ['sport', 'badminton', 'run', 'running', 'gym', 'exercise', 'football', 'basketball', 'swim', 'yoga', 'workout', 'training', 'match', 'team'],
  travel: ['travel', 'trip', 'city', 'visit', 'country', 'abroad', 'tour', 'journey', 'ticket', 'hotel', 'airport', 'mountain', 'beach', 'kyoto', 'japan'],
  work: ['work', 'job', 'career', 'office', 'company', 'boss', 'colleague', 'salary', 'interview', 'project', 'deadline', 'meeting', 'client'],
  growth: ['learn', 'learning', 'grow', 'growth', 'change', 'challenge', 'improve', 'practice', 'practise', 'goal', 'habit', 'progress', 'confidence', 'mistake'],
  people: ['friend', 'family', 'sister', 'brother', 'mother', 'father', 'parents', 'colleague', 'classmate', 'people', 'person', 'neighbour', 'neighbor'],
  daily: ['morning', 'evening', 'weekend', 'routine', 'sleep', 'wake', 'home', 'house', 'walk', 'park', 'weather', 'relax', 'busy', 'tired', 'shower']
};

function inferThemes(text) {
  const low = ' ' + String(text || '').toLowerCase().replace(/[^a-z\s']/g, ' ') + ' ';
  const hits = [];
  for (const key in THEME_KEYWORDS) {
    let n = 0;
    for (const w of THEME_KEYWORDS[key]) if (new RegExp('\\b' + w + '\\b').test(low)) n++;
    if (n > 0) hits.push({ theme: key, n });
  }
  return hits.sort((a, b) => b.n - a.n).map(h => h.theme);
}

function extractClusters(text, sessionId) {
  const themes = inferThemes(text);
  const scored = CLUSTER_LIB.map((c, idx) => {
    const base = scoreCluster(text, c);
    const themeMatch = themes.indexOf(c.theme);
    const bonus = themeMatch === 0 ? 2 : (themeMatch > 0 ? 1 : 0);
    return { c, idx, ...base, score: base.score + bonus, themeMatch };
  });

  const derived = scored.filter(s => s.score >= 2 && s.evidence).sort((a, b) => b.score - a.score || a.idx - b.idx);
  const picked = derived.slice(0, 3);

  // 不足 3 个：按"话题最贴近 + 关键词最接近"补齐，并标明不是直接来自原句
  if (picked.length < 3) {
    const rest = scored
      .filter(s => !picked.includes(s))
      .sort((a, b) => (b.themeMatch - a.themeMatch) || (b.score - a.score) || a.idx - b.idx);
    while (picked.length < 3 && rest.length) {
      const n = rest.shift();
      n.related = true;
      picked.push(n);
    }
  }

  return picked.map(({ c, score, usedItems, evidence, related }) => ({
    id: uid('w'),
    type: 'cluster',
    key: c.key,
    title: c.title,
    zh: c.zh,
    items: c.items.map(i => ({ ...i })),
    example: c.example,
    userExample: evidence || '',
    usedItems: usedItems || [],
    matched: !related,
    source: related ? 'related' : 'derived',
    relevance: score,
    theme: c.theme,
    status: 'new',
    createdAt: new Date().toISOString(),
    sessionId,
    practices: []
  }));
}

function buildPattern(key, sessionId, example, source, note) {
  const p = PATTERN_LIB.find(x => x.key === key) || PATTERN_LIB[PATTERN_LIB.length - 1];
  return {
    id: uid('w'),
    type: 'pattern',
    key: p.key,
    title: p.structure,
    structure: p.structure,
    parts: p.parts.slice(),
    zh: p.zh,
    scene: p.scene,
    example: p.example,
    userExample: example || '',
    source,          // used | upgrade | recommended
    sourceNote: note || '',
    matched: source !== 'recommended',
    status: 'new',
    createdAt: new Date().toISOString(),
    sessionId,
    practices: []
  };
}

const PATTERN_TRIGGERS = [
  { re: /\bthe reason (why|i|that)\b/i, key: 'reason', note: '你原话里已经在解释原因，这个句式可以把它说得更完整' },
  { re: /\bwhat i (like|love) most\b/i, key: 'like-most', note: '你原话里用了 What I like most，这正是今天的句式' },
  { re: /\bused to\b/i, key: 'used-to', note: '你原话里对比了过去和现在，这个句式很适合反复用' },
  { re: /\bnot just\b/i, key: 'not-just', note: '你原话里已经在往更深一层说，可以固定成这个句式' },
  { re: /\bthe more\b.*\bthe more\b/i, key: 'the-more', note: '你用了"越…越…"，这个句式已经在你原话里了' },
  { re: /\bsurprised me\b/i, key: 'surprised', note: '你原话里在强调最意外的一点' },
  { re: /\balways (wanted|been)\b/i, key: 'always-wanted', note: '你原话里表达了长期的愿望，这个句式正好承接' },
  { re: /\beven though\b/i, key: 'even-though', note: '你原话里有让步转折，可以固定成这个句式' },
  { re: /\b(one|the one) thing\b/i, key: 'one-thing', note: '你原话里在总结经验，适合用这个句式收尾' },
  { re: /\bmakes? me feel\b/i, key: 'makes-me-feel', note: '你原话里把感受和情境连起来了，这个句式可以复用' },
  { re: /\bbecause\b/i, key: 'reason', note: '你说了原因，可以升级成 The reason why … is that …', upgrade: true },
  { re: /\bbut\b/i, key: 'used-to', note: '你有转折，可以升级成 I used to …, but now I …', upgrade: true },
  { re: /\b(i )?(think|feel|believe|realize|learned)\b/i, key: 'one-thing', note: '你在表达看法，可以升级成 One thing I learned is that …', upgrade: true }
];

const THEME_PATTERN = {
  art: 'like-most', food: 'makes-me-feel', sport: 'the-more', travel: 'always-wanted',
  work: 'reason', growth: 'one-thing', people: 'not-just', daily: 'makes-me-feel'
};

function extractPattern(text, sessionId) {
  const sents = splitSentences(text);
  for (const trig of PATTERN_TRIGGERS.filter(t => !t.upgrade)) {
    const sent = sents.find(s => trig.re.test(s));
    if (sent) return buildPattern(trig.key, sessionId, sent.length > 150 ? sent.slice(0, 147) + '…' : sent, 'used', trig.note);
  }
  for (const trig of PATTERN_TRIGGERS.filter(t => t.upgrade)) {
    const sent = sents.find(s => trig.re.test(s));
    if (sent) return buildPattern(trig.key, sessionId, sent.length > 150 ? sent.slice(0, 147) + '…' : sent, 'upgrade', trig.note);
  }
  // 没有直接线索：按话题挑一个最贴近的常用句式
  const themes = inferThemes(text);
  const key = (themes.length && THEME_PATTERN[themes[0]]) || 'one-thing';
  const p = PATTERN_LIB.find(x => x.key === key);
  const sceneNote = themes.length
    ? `你今天聊的是${({ art: '音乐/书/电影', food: '食物', sport: '运动', travel: '旅行', work: '工作', growth: '学习与成长', people: '人', daily: '日常生活' })[themes[0]] || '这个话题'}，这个句式最常用来展开它`
    : '今天没有找到可以承接的句式，先给一个通用收尾句式';
  return buildPattern(key, sessionId, '', 'related', sceneNote);
}

function extractQuote(text) {
  const low = String(text || '').toLowerCase();
  const theme = QUOTE_THEMES.find(t => t.words.some(w => new RegExp('\\b' + w + '\\b').test(low)));
  const pool = theme ? theme.quotes : QUOTE_FALLBACK;
  const idx = Math.abs([...dateStr()].reduce((a, ch) => a + ch.charCodeAt(0), 0)) % pool.length;
  const q = pool[idx];
  const sents = splitSentences(text);
  const opinion = sents.find(s => /\b(think|feel|believe|love|like|want|because|learn|important|matter|realize|hope)\b/i.test(s)) || sents[0] || '';
  return { en: q.en, zh: q.zh, basedOn: opinion.length > 140 ? opinion.slice(0, 137).trim() + '…' : opinion, theme: theme ? theme.key : 'life' };
}

function createDailyLearning(session) {
  const text = (session.edited || session.raw || '').trim();
  const clusters = text ? extractClusters(text, session.id) : [];
  const pattern = text ? extractPattern(text, session.id) : null;
  const quote = text ? extractQuote(text) : null;
  session.rewrite = rewriteText(text);
  session.phrases = text ? extractUserPhrases(text) : [];
  state.words.push(...clusters);
  if (pattern) state.words.push(pattern);
  session.clusterIds = clusters.map(c => c.id);
  session.patternId = pattern ? pattern.id : null;
  session.quote = quote;
  saveState();
  return { clusters, pattern, quote, phrases: session.phrases, rewrite: session.rewrite };
}

/* =========================================================
   两次表达对比（规则版，标注为演示判断）
   ========================================================= */
function compareRounds(first, second) {
  const t1 = (first.edited || first.raw || '').trim();
  const t2 = (second.edited || second.raw || '').trim();
  const w1 = wordsOf(t1), w2 = wordsOf(t2);
  const fillers = ['um', 'uh', 'er', 'hmm', 'like', 'actually', 'basically'];
  const countFillers = ws => ws.filter(w => fillers.includes(w)).length;
  const uniq = ws => new Set(ws.filter(w => !STOP_WORDS.has(w))).size;
  const content1 = new Set(w1.filter(w => !STOP_WORDS.has(w)));
  const content2 = new Set(w2.filter(w => !STOP_WORDS.has(w)));
  let overlap = 0;
  content2.forEach(w => { if (content1.has(w)) overlap++; });
  const jaccard = (content1.size + content2.size - overlap) > 0 ? overlap / (content1.size + content2.size - overlap) : 0;
  const f1 = countFillers(w1), f2 = countFillers(w2);
  const u1 = uniq(w1) / Math.max(w1.length, 1), u2 = uniq(w2) / Math.max(w2.length, 1);

  const items = [];

  // 词群使用
  const clusters = (first.clusterIds || []).map(id => findWord(id)).filter(Boolean);
  const usedCluster = [];
  clusters.forEach(c => {
    c.items.forEach(it => {
      if (t2.toLowerCase().includes(it.en.toLowerCase())) usedCluster.push(it.en);
    });
  });
  items.push({
    label: '新词群是否使用',
    verdict: usedCluster.length ? 'good' : 'attention',
    text: usedCluster.length ? `用上了：${[...new Set(usedCluster)].join('、')}` : '这次还没有用上当天词群里的表达',
    evidence: usedCluster.length ? '' : '可以挑一个最顺口的搭配，自然地带进故事里，不必硬套。'
  });

  // 句式使用
  const pattern = first.patternId ? findWord(first.patternId) : null;
  let patternOk = false;
  if (pattern && SIGNALS[pattern.key]) patternOk = SIGNALS[pattern.key].test(t2);
  items.push({
    label: '句式是否正确使用',
    verdict: patternOk ? 'good' : 'attention',
    text: patternOk ? `检测到句式：${pattern.structure}` : (pattern ? `未检测到句式：${pattern.structure}` : '当天没有记录句式'),
    evidence: ''
  });

  // 流利度（口头禅 / 句子长度）
  items.push({
    label: '表达是否更连贯',
    verdict: f2 < f1 ? 'good' : (f2 === f1 ? 'same' : 'attention'),
    text: `填充词从 ${f1} 个变为 ${f2} 个，词数从 ${w1.length} 变为 ${w2.length}`,
    evidence: '填充词越少、句子越完整，通常说明表达更连贯（演示版按词频统计）。'
  });

  // 词汇丰富度
  items.push({
    label: '用词是否更丰富',
    verdict: u2 >= u1 ? 'good' : 'attention',
    text: `不重复实词占比：第一次 ${Math.round(u1 * 100)}% → 第二次 ${Math.round(u2 * 100)}%`,
    evidence: ''
  });

  // 思想是否保留
  items.push({
    label: '是否保留原始思想',
    verdict: jaccard >= 0.3 ? 'good' : 'attention',
    text: jaccard >= 0.3 ? `两次表达的实词重合度 ${Math.round(jaccard * 100)}%，核心内容保留` : `两次表达的实词重合度只有 ${Math.round(jaccard * 100)}%，内容可能偏离了原主题`,
    evidence: '演示版用词重合度粗略判断，仅供参考。'
  });

  // 发音分变化
  const a1 = first.assessment, a2 = second.assessment;
  if (a1 && a2 && a1.overall != null && a2.overall != null) {
    const delta = a2.overall - a1.overall;
    items.push({
      label: '发音分变化',
      verdict: delta > 0 ? 'good' : (delta === 0 ? 'same' : 'attention'),
      text: `${a1.overall} → ${a2.overall}（${delta > 0 ? '+' : ''}${delta}）`,
      evidence: '两次均由同一套音频特征规则计算，可直接比较。'
    });
  }

  return {
    items,
    scores: { first: a1 ? a1.overall : null, second: a2 ? a2.overall : null },
    meta: { createdAt: new Date().toISOString(), engine: 'demo-rules' }
  };
}

/* =========================================================
   主动造句判断 + 学习状态机
   ========================================================= */
function evaluatePractice(word, transcript) {
  const text = String(transcript || '').trim();
  const tokens = wordsOf(text);
  const checks = [];
  const low = text.toLowerCase();

  if (word.type === 'cluster') {
    const used = word.items.filter(it => low.includes(it.en.toLowerCase())).map(it => it.en);
    checks.push({ ok: used.length > 0, text: used.length ? `用上了目标表达：${used.join('、')}` : '没有检测到目标词群中的表达' });
  } else {
    const re = SIGNALS[word.key];
    const ok = re ? re.test(text) : false;
    checks.push({ ok, text: ok ? '句式结构使用正确' : '没有检测到目标句式结构' });
  }
  checks.push({ ok: tokens.length >= 5, text: tokens.length >= 5 ? `句子长度合适（${tokens.length} 个词）` : '句子太短，试着说完整一点' });
  const hasCore = /\b(i|you|he|she|it|we|they|there|this|that|my|the|a|an)\b/i.test(text) && tokens.length >= 4;
  checks.push({ ok: hasCore, text: hasCore ? '句子有主语和谓语' : '注意补全主语和动词' });
  const repeated = tokens.some((t, i) => i > 1 && t === tokens[i - 1] && t === tokens[i - 2]);
  checks.push({ ok: !repeated, text: repeated ? '避免连续重复同一个词' : '表达比较自然' });

  const okCount = checks.filter(c => c.ok).length;
  const verdict = okCount === checks.length ? 'correct' : (okCount >= Math.ceil(checks.length / 2) ? 'almost' : 'retry');
  return { verdict, checks, transcript: text };
}

function applyPractice(word, result, sec) {
  const practice = {
    id: uid('p'),
    date: today(),
    transcript: result.transcript,
    verdict: result.verdict,
    feedback: result.checks,
    sec: Math.max(1, Math.round(sec))
  };
  word.practices.push(practice);
  const corrects = word.practices.filter(p => p.verdict === 'correct');
  const dates = new Set(corrects.map(p => p.date));
  if (corrects.length >= 3 && dates.size >= 3) word.status = 'familiar';
  else if (corrects.length >= 1) word.status = 'developing';
  else if (word.status === 'new') word.status = 'practicing';
  return practice;
}

const STATUS_LABEL = { new: 'New', practicing: 'Practicing', developing: 'Developing', familiar: 'Familiar' };

/* ---------- 查询与计时 ---------- */
function findWord(id) { return state.words.find(w => w.id === id) || null; }
function findSession(id) { return state.sessions.find(s => s.id === id) || null; }
function logTime(type, sec, label, date, ref) {
  if (!sec || sec < 1) return;
  state.timeLogs.push({ id: uid('t'), date: date || today(), type, sec: Math.round(sec), label: label || '', ref: ref || null });
  saveState();
}
function monthTotal(ym, type) {
  // ym: 'YYYY-MM'
  let speaking = 0, vocab = 0;
  for (const t of state.timeLogs) {
    if (!t.date.startsWith(ym)) continue;
    if (t.type === 'speaking') speaking += t.sec; else vocab += t.sec;
  }
  return { speaking, vocab, total: speaking + vocab };
}
function dayTotals(date) {
  let speaking = 0, vocab = 0;
  for (const t of state.timeLogs) {
    if (t.date !== date) continue;
    if (t.type === 'speaking') speaking += t.sec; else vocab += t.sec;
  }
  return { speaking, vocab, total: speaking + vocab };
}

/* =========================================================
   图标与小组件
   ========================================================= */
const ICON_PLAY = '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M4 6v12l6-6z"/><path d="M20 12a8 8 0 0 1-8 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M12 7a5 5 0 0 1 5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const playBtn = (text, title) => `<button class="play-btn" data-speak="${esc(text)}" title="${esc(title || '播放发音')}" aria-label="播放">${ICON_PLAY}</button>`;
const statusBadge = s => `<span class="status-badge s-${s}">${STATUS_LABEL[s] || s}</span>`;
const scoreClass = v => v == null ? '' : (v >= 75 ? '' : (v >= 60 ? 'mid' : 'low'));

function assessmentHTML(a, opts = {}) {
  if (!a) return `<div class="banner banner-warn">本次没有可用的音频分析结果（可能音频过短或浏览器不支持解码）。文字记录已保存。</div>`;
  const dimLabels = [
    ['pronunciation', 'Pronunciation'],
    ['stress', 'Stress'],
    ['intonation', 'Intonation'],
    ['fluency', 'Fluency'],
    ['clarity', 'Clarity']
  ];
  const dims = dimLabels.map(([k, label]) => {
    const v = a.dims ? a.dims[k] : null;
    if (v == null) {
      return `<div class="dim-row"><span class="dl">${label}</span><span class="dim-track"></span><span class="dv na" title="本次无法可靠评估">—</span></div>`;
    }
    return `<div class="dim-row"><span class="dl">${label}</span><span class="dim-track"><span class="dim-fill ${scoreClass(v)}" style="width:${v}%"></span></span><span class="dv">${v}</span></div>`;
  }).join('');
  return `
    <div class="assess-top">
      <div class="ring" style="--p:${a.overall}"><div class="ring-in"><b>${a.overall}</b><span>Overall</span></div></div>
      <div class="dims">${dims}</div>
    </div>
    <div class="small muted" style="margin-top:12px">时长 ${fmtDur(a.meta && a.meta.durationSec || 0)} · 语音占比 ${a.meta ? a.meta.speechRatio : '—'}% · 停顿 ${a.meta ? a.meta.pauseCount : '—'} 次 · 分数由本次录音的音量、节奏与音高特征计算，不代表音素级准确度</div>
  `;
}

function clusterCardHTML(w, opts = {}) {
  const items = w.items.map(it => `<div class="item-line">${playBtn(it.en)}<span class="txt"><b>${esc(it.en)}</b><span>${esc(it.zh)}</span></span></div>`).join('');
  const srcTag = w.source === 'related'
    ? `<span class="tag t-warn" title="不是直接来自你的原句，是按你今天的话题挑的最贴近的一组">贴近你话题</span>`
    : `<span class="tag t-ok">来自你原话</span>`;
  return `
    <div class="cluster-card">
      <div class="row"><span class="tag t-gray">Word Cluster</span>${srcTag}${opts.showStatus ? statusBadge(w.status) : ''}</div>
      <div class="ct">${esc(w.title)}</div>
      <div class="zh">${esc(w.zh)}</div>
      ${items}
      <div class="ex-line">${playBtn(w.example)}<span class="ex-t"><i>Example</i>${esc(w.example)}</span></div>
      ${w.userExample ? `<div class="user-ex"><i>依据你原文</i>${esc(w.userExample)}</div>` : ''}
      ${opts.actions || ''}
    </div>`;
}

function patternCardHTML(w, opts = {}) {
  const parts = (w.parts || []).map(p => `<span>${esc(p)}</span>`).join('');
  const srcTag = w.source === 'used' ? '<span class="tag t-ok">来自你原话</span>'
    : (w.source === 'upgrade' ? '<span class="tag t-warn">可升级的句式</span>'
      : (w.source === 'related' ? '<span class="tag t-warn">贴近你话题</span>' : '<span class="tag t-gray">通用句式</span>'));
  return `
    <div class="pattern-card">
      <div class="row"><span class="tag t-blue">Sentence Pattern</span>${srcTag}${opts.showStatus ? statusBadge(w.status) : ''}</div>
      <div class="pattern-struct">${esc(w.structure)}</div>
      <div class="pattern-parts">${parts}</div>
      <div class="zh small muted">${esc(w.zh)}</div>
      <div class="small" style="margin-top:6px"><b>使用场景：</b>${esc(w.scene)}</div>
      ${w.sourceNote ? `<div class="small muted" style="margin-top:6px">${esc(w.sourceNote)}</div>` : ''}
      <div class="ex-line" style="margin-top:8px">${playBtn(w.example)}<span class="ex-t"><i>Example</i>${esc(w.example)}</span></div>
      ${w.userExample ? `<div class="user-ex"><i>依据你原文</i>${esc(w.userExample)}</div>` : ''}
      ${opts.actions || ''}
    </div>`;
}

function quoteCardHTML(q) {
  if (!q) return '';
  return `<div class="quote-card"><div class="qen">“${esc(q.en)}”</div><div class="qzh">${esc(q.zh)}</div>${q.basedOn ? `<div class="qsrc">来自你今天的表达：${esc(q.basedOn)}</div>` : ''}</div>`;
}

function comparisonHTML(cmp) {
  if (!cmp) return '';
  const map = { good: ['t-ok', '✓'], attention: ['t-warn', '!'], same: ['t-gray', '='] };
  const rows = cmp.items.map(it => {
    const [cls, mark] = map[it.verdict] || map.same;
    return `<div class="comp-row"><span class="cl">${esc(it.label)}</span><span class="cv"><span class="tag ${cls}">${mark}</span> ${esc(it.text)}${it.evidence ? `<span class="ce">${esc(it.evidence)}</span>` : ''}</span></div>`;
  }).join('');
  return `
    <div class="sec-title"><span class="dot"></span>第一次 vs 第二次表达</div>
    <div class="comparison-list">${rows}</div>
    <div class="small muted" style="margin-top:8px">以上对比由本地规则生成（演示版），正式版由语言模型基于两次原文进行判断。</div>`;
}

/* =========================================================
   弹层（确认框 / 详情）
   ========================================================= */
function openModal(html) {
  $('#modalRoot').innerHTML = `<div class="modal-mask" data-act="modal-mask"><div class="modal" role="dialog">${html}</div></div>`;
  document.body.style.overflow = 'hidden';
}
function closeModal() {
  $('#modalRoot').innerHTML = '';
  document.body.style.overflow = '';
}
function confirmDialog({ title, body, okText = '确定', danger = false }) {
  return new Promise(resolve => {
    openModal(`
      <div class="modal-h"><h3>${esc(title)}</h3><button class="modal-close" data-act="confirm-cancel" aria-label="关闭">×</button></div>
      <div class="modal-b">
        <p class="small" style="color:#4b4034">${body}</p>
        <div class="row" style="margin-top:16px;justify-content:flex-end">
          <button class="btn btn-sm" data-act="confirm-cancel">取消</button>
          <button class="btn btn-sm ${danger ? 'btn-danger' : 'btn-primary'}" data-act="confirm-ok">${esc(okText)}</button>
        </div>
      </div>`);
    const done = v => { closeModal(); resolve(v); };
    const root = $('#modalRoot');
    root.querySelector('[data-act="confirm-ok"]').addEventListener('click', () => done(true));
    root.querySelectorAll('[data-act="confirm-cancel"]').forEach(el => el.addEventListener('click', () => done(false)));
    // 点击遮罩或按 Esc 视为取消，避免 Promise 悬空
    root.querySelector('.modal-mask').addEventListener('click', e => { if (e.target === e.currentTarget) done(false); });
    const onKey = e => { if (e.key === 'Escape') { document.removeEventListener('keydown', onKey); done(false); } };
    document.addEventListener('keydown', onKey);
  });
}

/* 没有转写出文字时，允许用户手动补一句再结束 */
function promptTranscriptDialog() {
  return new Promise(resolve => {
    openModal(`
      <div class="modal-h"><h3>没有识别到文字</h3><button class="modal-close" data-act="prompt-cancel" aria-label="关闭">×</button></div>
      <div class="modal-b">
        <p class="small" style="color:#4b4034">当前浏览器没有把语音转成文字（Safari 或网络问题都可能导致）。你可以把刚才说的内容简单写下来，用于生成词群与句式；也可以直接结束，只保留录音评估。</p>
        <textarea class="edit-area" id="promptTranscript" style="min-height:96px" placeholder="Type what you said (optional)…"></textarea>
        <div class="row" style="margin-top:14px;justify-content:flex-end">
          <button class="btn btn-sm" data-act="prompt-cancel">返回继续录音</button>
          <button class="btn btn-sm btn-primary" data-act="prompt-ok">结束并保存</button>
        </div>
      </div>`);
    const root = $('#modalRoot');
    const finish = v => { closeModal(); resolve(v); };
    root.querySelector('[data-act="prompt-ok"]').addEventListener('click', () => finish($('#promptTranscript').value.trim()));
    root.querySelectorAll('[data-act="prompt-cancel"]').forEach(el => el.addEventListener('click', () => finish(null)));
    root.querySelector('.modal-mask').addEventListener('click', e => { if (e.target === e.currentTarget) finish(null); });
  });
}

/* =========================================================
   草稿（异常退出恢复）
   ========================================================= */
const DRAFT_KEY = 'ss_draft_v1';
let lastDraftAt = 0;
function maybeSaveDraft(force) {
  if (speak.phase !== 'recording' && speak.phase !== 'paused') return;
  const now = Date.now();
  if (!force && now - lastDraftAt < 1500) return;
  lastDraftAt = now;
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      mode: speak.mode, parentId: speak.parentId, groupId: speak.groupId, topic: speak.topic,
      text: [speak.text, SpeechIn.finalText].filter(Boolean).join(' ').trim(),
      elapsedSec: speak.baseElapsed + Recorder.elapsed(),
      date: today()
    }));
  } catch (e) { /* ignore */ }
}
function clearDraft() { try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* ignore */ } }
function readDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
    if (d && d.date === today()) return d;
  } catch (e) { /* ignore */ }
  return null;
}

/* =========================================================
   Speak 控制器
   ========================================================= */
const speak = {
  phase: 'idle',            // idle | recording | paused | processing | result
  mode: 'round1',
  parentId: null,
  groupId: null,
  topic: '',
  text: '',
  baseElapsed: 0,
  resultId: null,
  restored: false,
  starting: false
};

function resetSpeak(mode = 'round1', parentId = null) {
  speak.phase = 'idle'; speak.mode = mode; speak.parentId = parentId;
  speak.topic = ''; speak.text = ''; speak.baseElapsed = 0; speak.resultId = null; speak.restored = false; speak.starting = false;
  Recorder.onTick = null;
  clearDraft();
}

function transcriptDisplay(finalText, interim) {
  const box = $('#transcriptBox');
  if (!box) return;
  box.innerHTML = esc(finalText) + (interim ? `<span class="transcript-interim"> ${esc(interim)}</span>` : '');
  box.scrollTop = box.scrollHeight;
}

function updateRecorderUI() {
  const timerEl = $('#timer');
  if (!timerEl) return;
  const sec = speak.baseElapsed + Recorder.elapsed();
  timerEl.textContent = fmtClock(sec);
  const mic = $('#micBtn');
  const status = $('#recStatus');
  const actions = $('#recActions');
  if (!mic) return;
  mic.classList.toggle('recording', speak.phase === 'recording');
  mic.classList.toggle('paused', speak.phase === 'paused');
  const micLabel = speak.phase === 'recording' ? 'Pause' : (speak.phase === 'paused' ? 'Resume' : 'Start Speaking');
  mic.setAttribute('aria-label', micLabel);
  mic.title = micLabel;

  if (speak.phase === 'recording') {
    status.textContent = SpeechIn.supported ? '正在录音 · 实时转写中' : '正在录音（当前浏览器不支持实时转写，结束后可手动输入文字）';
    actions.innerHTML = `
      <button class="btn btn-sm" data-act="pause">Pause</button>
      <button class="btn btn-sm btn-primary" data-act="end">End Session</button>
      <button class="btn btn-sm btn-ghost" data-act="restart">Restart</button>`;
  } else if (speak.phase === 'paused') {
    status.textContent = '已暂停 · 计时已停止，可随时继续';
    actions.innerHTML = `
      <button class="btn btn-sm btn-primary" data-act="resume">Resume</button>
      <button class="btn btn-sm" data-act="end">End Session</button>
      <button class="btn btn-sm btn-ghost" data-act="restart">Restart</button>`;
  } else {
    status.textContent = speak.text ? '已恢复未完成的内容，点击麦克风继续补充' : '点击麦克风开始自由表达';
    actions.innerHTML = `<button class="btn btn-primary" data-act="start">${speak.text ? 'Continue Speaking' : 'Start Speaking'}</button>`;
  }
}

async function startRecording() {
  if (speak.phase !== 'idle' || speak.starting) return;
  if (!Recorder.isSupported()) { toast('当前浏览器不支持录音，请使用新版 Chrome / Safari / Edge'); return; }
  speak.starting = true;
  try {
    SpeechIn.reset();
    Recorder.onTick = () => { updateRecorderUI(); maybeSaveDraft(); };
    await Recorder.start($('#wave'));
  } catch (e) {
    speak.starting = false;
    if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) toast('麦克风权限被拒绝，请在浏览器设置中允许后重试');
    else if (e && e.name === 'NotFoundError') toast('没有检测到麦克风设备');
    else toast('无法开始录音：' + (e && e.message ? e.message : e));
    return;
  }
  speak.starting = false;
  speak.phase = 'recording';
  SpeechIn.onUpdate = (final, interim) => {
    transcriptDisplay([speak.text, final].filter(Boolean).join(' '), interim);
  };
  if (SpeechIn.supported) SpeechIn.start();
  else {
    const hint = $('#srHint');
    if (hint) hint.innerHTML = `<div class="banner banner-warn">当前浏览器不支持实时语音转写。你仍可以录音，结束后在文本框里手动输入或修改文字。</div>`;
  }
  updateRecorderUI();
  maybeSaveDraft(true);
}

function pauseRecording() {
  if (speak.phase !== 'recording') return;
  Recorder.pause();
  SpeechIn.pause();
  SpeechIn.interim = '';
  // 把已确认的转写并入 speak.text，避免切页面/暂停后丢失
  const srFinal = SpeechIn.finalText.trim();
  if (srFinal) {
    speak.text = [speak.text, srFinal].filter(Boolean).join(' ').trim();
    SpeechIn.finalText = '';
  }
  speak.phase = 'paused';
  transcriptDisplay(speak.text, '');
  updateRecorderUI();
  maybeSaveDraft(true);
}

function resumeRecording() {
  if (speak.phase !== 'paused') return;
  Recorder.waveEl = $('#wave');
  Recorder.resume();
  if (SpeechIn.supported) SpeechIn.start();
  speak.phase = 'recording';
  updateRecorderUI();
}

async function restartRecording() {
  if (speak.phase !== 'recording' && speak.phase !== 'paused') return;
  const ok = await confirmDialog({ title: '重新开始？', body: '当前这段录音和文字将被丢弃，计时清零。', okText: '重新开始', danger: true });
  if (!ok) return;
  SpeechIn.stop(); SpeechIn.reset();
  Recorder.cancel();
  speak.phase = 'idle'; speak.text = ''; speak.baseElapsed = 0; speak.topic = '';
  clearDraft();
  renderSpeak();
}

async function endRecording() {
  if (speak.phase !== 'recording' && speak.phase !== 'paused') return;
  const srNow = [SpeechIn.finalText, SpeechIn.interim].filter(Boolean).join(' ').trim();
  const hasText = !!(speak.text || srNow);
  let extraText = '';
  if (!hasText) {
    // 浏览器没有转写出文字（常见于 Safari / 识别失败）：允许手动补上再结束
    const typed = await promptTranscriptDialog();
    if (typed === null) return;
    extraText = typed;
  } else {
    const ok = await confirmDialog({
      title: '结束本次表达？',
      body: `已录制 ${fmtClock(speak.baseElapsed + Recorder.elapsed())}，结束后将基于这段真实录音生成评估，并整理今日学习内容。`,
      okText: '结束并评估'
    });
    if (!ok) return;
  }
  speak.phase = 'processing';
  const srFinal = [SpeechIn.finalText, SpeechIn.interim].filter(Boolean).join(' ').trim();
  SpeechIn.stop(); SpeechIn.reset();
  Recorder.onTick = null;
  const res = await Recorder.stop();
  const fullText = [speak.text, srFinal, extraText].filter(Boolean).join(' ').trim();
  speak.text = fullText;
  clearDraft();
  renderSpeak();

  const dur = res ? res.durationSec : 0;
  let assessment = null;
  if (res && res.blob && dur >= 3) {
    const r = await analyzeAudio(res.blob, fullText);
    if (r && r.error) {
      const map = { decode: '音频解码失败（浏览器不支持该录音格式）', 'too-short': '录音太短（不足 3 秒），无法评估', silent: '没有检测到清晰的人声，请靠近麦克风重试', empty: '没有录到音频' };
      toast(map[r.error] || '音频分析失败');
      assessment = null;
    } else assessment = r;
  } else if (dur < 3) {
    toast('录音不足 3 秒，已保存文字但未生成评分');
  }
  speak.baseElapsed = 0;
  finalizeSession(fullText, dur, assessment, res && res.blob ? { blob: res.blob, mime: res.mime, dur } : null);
}

function finalizeSession(text, dur, assessment, audio) {
  const now = new Date();
  let session;
  if (speak.mode === 'round2' && speak.parentId) {
    const parent = findSession(speak.parentId);
    session = {
      id: uid('s'), groupId: parent ? parent.groupId : uid('g'), round: 2, date: today(), createdAt: now.toISOString(),
      raw: text, edited: text, durationSec: Math.round(dur), assessment,
      clusterIds: [], patternId: null, quote: null, parentId: speak.parentId, comparison: null
    };
    state.sessions.push(session);
    if (parent) session.comparison = compareRounds(parent, session);
    session.rewrite = rewriteText(text);
    session.phrases = text ? extractUserPhrases(text) : [];
    logTime('speaking', dur, '第二次表达', today(), session.id);
  } else {
    session = {
      id: uid('s'), groupId: uid('g'), round: 1, date: today(), createdAt: now.toISOString(),
      raw: text, edited: text, durationSec: Math.round(dur), assessment,
      clusterIds: [], patternId: null, quote: null, parentId: null, comparison: null
    };
    state.sessions.push(session);
    logTime('speaking', dur, '自由表达', today(), session.id);
    createDailyLearning(session);
  }
  saveState();
  if (audio && audio.blob) {
    AudioDB.put({ id: session.id, blob: audio.blob, mime: audio.mime || '', dur: Math.round(dur), date: session.date });
  }
  speak.phase = 'result';
  speak.resultId = session.id;
  renderSpeak();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ---------- Speak 视图渲染 ---------- */
function renderSpeak() {
  const view = $('#view');
  if (speak.phase === 'result') { renderSpeakResult(view); return; }
  if (speak.phase === 'processing') {
    view.innerHTML = `
      <div class="page-head"><h1>Speak</h1></div>
      <div class="card" style="text-align:center;padding:48px 20px">
        <div style="font-size:16px;font-weight:700;font-family:Georgia,serif">Analyzing your recording…</div>
        <p class="small muted" style="margin-top:8px">正在分析真实录音并生成评估与今日学习内容，请稍候。</p>
      </div>`;
    return;
  }

  const draft = !speak.restored ? readDraft() : null;
  const panel = ui.speak.panel;
  const topicsHTML = TOPICS.map(g => `
    <div class="topic-group">
      <div class="gname">${esc(g.group)}</div>
      <div class="topic-chips">${g.items.map(t => `<button class="topic-chip ${speak.topic === t ? 'on' : ''}" data-act="topic" data-topic="${esc(t)}">${esc(t)}</button>`).join('')}</div>
    </div>`).join('');

  view.innerHTML = `
    <div class="page-head">
      <h1>Speak</h1>
      <p>自由表达 · 多段合并 · 实时转写 · 基于真实录音的评估</p>
    </div>
    ${speak.mode === 'round2' ? `<div class="banner banner-info"><b>Round 2 ·</b> Now, try telling the same story again in your own words. 第二次表达会与第一次进行对比。</div>` : ''}
    ${draft ? `<div class="banner banner-ok">
      <b>发现今天未完成的表达</b>（${fmtDur(draft.elapsedSec || 0)}${draft.text ? '，已转写 ' + draft.text.split(/\s+/).length + ' 个词' : ''}）。录音无法恢复，但文字与计时可以继续。
      <button class="link-btn" data-act="restore-draft" style="margin-left:6px">恢复</button>
      <button class="link-btn" data-act="discard-draft" style="margin-left:8px">丢弃</button>
    </div>` : ''}
    <div class="card rec-card">
      <div class="rec-stage">
        <button class="mic-btn" id="micBtn" data-act="mic" aria-label="Start Speaking" title="Start Speaking">
          <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>
        </button>
        <div class="peek-row">
          <button class="peek-btn ${panel === 'guide' ? 'on' : ''}" data-act="peek" data-panel="guide">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4 6h16M4 12h11M4 18h7"/></svg>
            Guide
          </button>
          <button class="peek-btn ${panel === 'topics' ? 'on' : ''}" data-act="peek" data-panel="topics">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.5.4.8 1 .8 1.6h5.4c0-.6.3-1.2.8-1.6A6 6 0 0 0 12 3z"/></svg>
            Topics
          </button>
        </div>
        <div class="timer" id="timer">${fmtClock(speak.baseElapsed)}</div>
        <div class="rec-status" id="recStatus">点击麦克风开始自由表达</div>
        <div class="wave" id="wave">${'<i></i>'.repeat(28)}</div>
        <div class="rec-actions" id="recActions"></div>
      </div>

      <div class="peek-panel ${panel ? '' : 'hidden'}" id="peekPanel">
        <div class="peek-head">
          <b>${panel === 'topics' ? 'Not sure what to talk about?' : 'Storytelling Guide'}</b>
          <button class="peek-close" data-act="peek" data-panel="none" aria-label="收起">×</button>
        </div>
        ${panel === 'topics'
          ? `<div class="hint small muted" style="margin-bottom:8px">选一个当起点，也可以什么都不选直接说。</div>${topicsHTML}`
          : `<div class="guide-compact">${GUIDE.map(g => `<div class="gc-item"><b>${esc(g.name)}</b><span>${esc(g.q)}</span></div>`).join('')}</div>`}
      </div>

      <div class="transcript-box" id="transcriptBox" data-placeholder="Your words will appear here…"></div>
      <div id="srHint"></div>
      ${speak.topic ? `<div class="small muted" style="margin-top:8px" id="topicHint">当前话题：<b>${esc(speak.topic)}</b>（不强制，可忽略）</div>` : `<div class="small muted" style="margin-top:8px;display:none" id="topicHint"></div>`}
    </div>
    <div class="footer-note">原始音频只用于本次转写与评估，处理完成后立即丢弃，不会保存。</div>
  `;
  updateRecorderUI();
  transcriptDisplay(speak.text, '');
}

function rewriteHTML(rw) {
  if (!rw) return '';
  const hasText = (rw.corrected || '').trim();
  if (!hasText) return '<div class="small muted">还没有文字内容。</div>';
  const changes = rw.changes || [];
  const list = changes.length
    ? `<div class="fix-list">${changes.map(c => `
        <div class="fix-row">
          <span class="tag ${c.kind === 'error' ? 't-bad' : (c.kind === 'upgrade' ? 't-blue' : 't-gray')}">${c.kind === 'error' ? '修正' : (c.kind === 'upgrade' ? '升级' : '清理')}</span>
          <span class="fix-body">
            <span class="fix-diff"><s>${esc(c.before)}</s> → <b>${esc(c.after)}</b></span>
            <span class="fix-why">${esc(c.reason)}</span>
          </span>
        </div>`).join('')}</div>`
    : `<div class="banner banner-ok" style="margin:0">没有发现明显的语法问题，表达已经比较干净。</div>`;
  return `
    <div class="rewrite-box">
      <div class="rewrite-label">修改后的版本（保留你的原意，只改表达）</div>
      <div class="rewrite-text" id="rewriteText">${esc(rw.corrected)}</div>
      <div class="row" style="margin-top:8px">
        ${playBtn(rw.corrected, '播放修改后的版本')}
        <span class="small muted">${rw.stats ? `修正 ${rw.stats.fixed} · 升级 ${rw.stats.upgraded} · 清理 ${rw.stats.cleaned}` : ''}</span>
      </div>
    </div>
    ${list}
    <div class="small muted" style="margin-top:8px">以上由本地规则引擎生成：只处理常见错误、口头填充词和更自然的用词，不做整段重写。正式版会由语言模型给出更贴近你风格的改写。</div>`;
}

function phrasesHTML(phrases) {
  if (!phrases || !phrases.length) return '';
  return `
    <div class="sec-title"><span class="dot"></span>你原文里已经用到的表达</div>
    <div class="phrase-grid">
      ${phrases.map(p => `
        <div class="phrase-card">
          <div class="row" style="gap:6px">${playBtn(p.en)}<b>${esc(p.en)}</b><span class="small muted">${esc(p.zh)}</span></div>
          ${p.sentence ? `<div class="small muted" style="margin-top:4px">${esc(p.sentence)}</div>` : ''}
        </div>`).join('')}
    </div>`;
}

function renderSpeakResult(view) {
  const s = findSession(speak.resultId);
  if (!s) { speak.phase = 'idle'; renderSpeak(); return; }
  const isRound2 = s.round === 2;
  const clusters = (s.clusterIds || []).map(id => findWord(id)).filter(Boolean);
  const pattern = s.patternId ? findWord(s.patternId) : null;
  const parent = s.parentId ? findSession(s.parentId) : null;
  const text = (s.edited || s.raw || '').trim();
  const rw = s.rewrite || rewriteText(text);
  const phrases = s.phrases || (text ? extractUserPhrases(text) : []);

  view.innerHTML = `
    <div class="page-head">
      <h1>${isRound2 ? '第二次表达' : '表达完成'}</h1>
      <p>${fmtDateCN(s.date)} · 时长 ${fmtDur(s.durationSec)} · ${isRound2 ? '与第一次表达对比' : '已生成修改建议与今日学习'}</p>
    </div>

    <div class="card">
      <div class="sec-title" style="margin-top:0"><span class="dot"></span>你说的话</div>
      ${text
        ? `<div class="say-box" id="sayBox">${esc(text)}</div>
           <div class="row" style="margin-top:8px">
             ${playBtn(text, '播放你说的内容')}
             <button class="btn btn-sm" data-act="copy-text" data-id="${s.id}">复制原文</button>
             <button class="btn btn-sm" data-act="copy-ai" data-id="${s.id}">复制给 AI 提炼</button>
             <span class="small muted">${wordsOf(text).length} 个词</span>
           </div>`
        : `<div class="banner banner-warn" style="margin-top:0">这次没有拿到文字。你用的浏览器（iPhone 上的 Safari、以及多数手机浏览器）没有提供语音识别接口，录音能留下，但不会自动变成文字。下面三个办法任选一个。</div>
           <ol class="small" style="margin:0 0 10px 18px;line-height:1.85;color:#4b4034">
             <li><b>边听边写</b>：点下面「本次录音」的播放键，用手机输入法的语音听写功能把内容说出来。</li>
             <li><b>外部转写</b>：点录音卡片的「下载」，把文件上传到讯飞听见 / 豆包 / 剪映等工具转成文字，再粘到下面的框里。</li>
             <li><b>换浏览器录音</b>：用电脑的 Chrome 或安卓 Chrome 打开同一个网址，录音时会自动转成文字。</li>
           </ol>
           <textarea class="edit-area" id="fillTranscript" style="min-height:110px" placeholder="把文字粘贴或听写到这里…"></textarea>
           <div class="row" style="margin-top:8px">
             <button class="btn btn-sm btn-primary" data-act="fill-transcript" data-id="${s.id}">生成修改建议与学习内容</button>
           </div>`}
      ${text ? `
      <details class="edit-details" style="margin-top:12px">
        <summary>修正识别错误（原始转录会单独保留）</summary>
        <textarea class="edit-area" id="editTranscript" data-input="edit-transcript" placeholder="在这里修正识别错误的单词或句子…">${esc(s.edited || '')}</textarea>
        <div class="row" style="margin-top:8px">
          <button class="btn btn-sm btn-primary" data-act="save-edit" data-id="${s.id}">保存修正</button>
          ${!isRound2 ? `<button class="btn btn-sm" data-act="regen-learning" data-id="${s.id}">按修正后的文字重新生成</button>` : ''}
          <span class="small muted" id="editHint"></span>
        </div>
        ${s.raw && s.raw !== s.edited ? `<details style="margin-top:8px"><summary class="small muted">查看原始转录</summary><div class="transcript-box" style="min-height:auto;max-height:120px;margin-top:6px">${esc(s.raw)}</div></details>` : ''}
      </details>` : ''}
    </div>

    <div class="card">
      <div class="sec-title" style="margin-top:0"><span class="dot"></span>本次录音</div>
      <div id="audioSlot" class="small muted">正在读取录音…</div>
      <div class="small muted" style="margin-top:8px">录音保存在这台设备上，用来回放核对内容；如果浏览器没有转出文字，可以一边听一边在这里补写。</div>
    </div>

    <div class="card">
      <div class="sec-title" style="margin-top:0"><span class="dot"></span>修改建议</div>
      ${rewriteHTML(rw)}
    </div>

    <div class="card">
      <div class="sec-title" style="margin-top:0"><span class="dot"></span>Pronunciation Assessment</div>
      ${assessmentHTML(s.assessment)}
    </div>

    ${isRound2 ? `
      <div class="card">
        ${comparisonHTML(s.comparison)}
        ${parent ? `<div class="row" style="margin-top:12px"><button class="btn btn-sm" data-act="open-session" data-id="${parent.id}">查看第一次表达</button></div>` : ''}
      </div>` : `
      <div class="card">
        <div class="sec-title" style="margin-top:0"><span class="dot"></span>Today's Learning</div>
        ${clusters.length ? `<div class="learn-grid">${clusters.map(c => clusterCardHTML(c)).join('')}</div>`
          : `<div class="banner banner-warn" style="margin-top:0">今天的内容里没有提炼出足够相关的词群。先把内容说具体一点（人、地点、发生了什么），词群会更贴。</div>`}
        ${pattern ? `<div style="margin-top:14px">${patternCardHTML(pattern)}</div>` : ''}
        ${phrases.length ? `<div style="margin-top:16px">${phrasesHTML(phrases)}</div>` : ''}
        ${s.quote ? `<div style="margin-top:16px"><div class="sec-title"><span class="dot"></span>Daily Quote</div>${quoteCardHTML(s.quote)}</div>` : ''}
        <div class="row" style="margin-top:16px">
          <button class="btn btn-accent" data-act="start-round2" data-id="${s.id}">Start Second Speaking</button>
          <button class="btn" data-act="new-session">再录一段新的表达</button>
          <button class="btn btn-ghost" data-act="go-history">查看历史记录</button>
        </div>
        <div class="small muted" style="margin-top:10px">词群与句式已加入 My Words，可随时独立复习和练习。</div>
      </div>`}

    <div class="row" style="margin-top:16px">
      <button class="btn" data-act="new-session">开始新的表达</button>
      <button class="btn btn-ghost" data-act="go-words">去 My Words 练习</button>
      <button class="btn btn-ghost" data-act="go-history">查看历史</button>
    </div>
    <div class="footer-note">录音只保存在这台设备上，不会上传，可随时在设置里清空。</div>
  `;
  mountAudio(s.id, 'audioSlot');
}

/* =========================================================
   My Words 视图
   ========================================================= */
function renderWords() {
  const view = $('#view');
  const tab = ui.words.tab;
  const isCluster = tab === 'cluster';
  const all = state.words
    .filter(w => w.type === tab)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const t = today();
  const isToday = w => {
    const s = findSession(w.sessionId);
    if (s && s.date === t) return true;
    const local = w.createdAt ? dateStr(new Date(w.createdAt)) : '';
    return local === t;
  };
  const groups = [
    { key: 'today', label: '今天新增', hint: '来自今天表达里沉淀出的内容', items: all.filter(w => isToday(w)) },
    { key: 'review', label: '待复习 · 未学过', hint: '收录后还没开口练过', items: all.filter(w => !isToday(w) && w.practices.length === 0 && w.status !== 'familiar') },
    { key: 'learning', label: '学习中', hint: '开口练过，但还需要巩固', items: all.filter(w => !isToday(w) && w.practices.length > 0 && w.status !== 'familiar') },
    { key: 'mastered', label: '已掌握', hint: '能脱离例句独立使用', items: all.filter(w => w.status === 'familiar') }
  ].filter(g => g.items.length);

  // 今天有表达但没沉淀出内容时，给一个直达入口
  const todaySessions = state.sessions.filter(s => s.date === t && s.round === 1);
  const emptyToday = todaySessions.find(s => !(s.clusterIds || []).length && !s.patternId);
  const tip = emptyToday
    ? `<div class="banner banner-warn">今天有一条表达没有沉淀出${isCluster ? '词群' : '句式'}（多半是当时没有拿到文字）。<button class="link-btn" data-act="open-session" data-id="${emptyToday.id}">打开那次表达补上文字</button></div>`
    : (!groups.some(g => g.key === 'today') ? `<div class="banner banner-info">今天还没有新的${isCluster ? '词群' : '句式'}。去 Speak 说一段，会自动沉淀到这里。</div>` : '');

  view.innerHTML = `
    <div class="page-head">
      <h1>My Words</h1>
      <p>${isCluster ? '词群' : '句式'}库 · 按学习进度分组 · 点击进入练习</p>
    </div>
    <div class="tabs">
      <button class="tab ${isCluster ? 'active' : ''}" data-act="word-tab" data-tab="cluster">Word Clusters (${state.words.filter(w => w.type === 'cluster').length})</button>
      <button class="tab ${!isCluster ? 'active' : ''}" data-act="word-tab" data-tab="pattern">Sentence Patterns (${state.words.filter(w => w.type === 'pattern').length})</button>
    </div>
    ${tip}
    ${groups.length ? groups.map(g => `
      <div class="lib-section">
        <div class="lib-section-head">
          <b>${g.label}</b>
          <span class="cnt">${g.items.length}</span>
          <span class="lib-section-hint">${g.hint}</span>
        </div>
        <div class="lib-grid">
          ${g.items.map(w => {
            const srcTag = w.type === 'pattern'
              ? (w.source === 'used' ? '<span class="tag t-ok">来自你原话</span>' : (w.source === 'upgrade' ? '<span class="tag t-warn">可升级</span>' : (w.source === 'related' ? '<span class="tag t-warn">贴近话题</span>' : '')))
              : (w.source === 'related' ? '<span class="tag t-warn">贴近话题</span>' : '<span class="tag t-ok">来自原话</span>');
            return `
            <div class="lib-card" data-act="open-word" data-id="${w.id}">
              <div class="lt"><b>${esc(isCluster ? w.title : w.structure)}</b>${statusBadge(w.status)}</div>
              <div class="lz">${esc(w.zh)}</div>
              <div class="le">${esc(w.example)}</div>
              <div class="lm">
                <span>${srcTag}</span>
                <span>${w.practices.length ? `练过 ${w.practices.length} 次` : '未练习'}</span>
                <span style="margin-left:auto">${esc((findSession(w.sessionId) || {}).date || '')}</span>
              </div>
            </div>`; }).join('')}
        </div>
      </div>`).join('')
      : `<div class="empty"><b>${isCluster ? '还没有词群' : '还没有句式'}</b>完成一次自由表达后会自动生成；不足时也会按你今天的话题挑最贴近的一组。</div>`}
    <div class="footer-note">状态：New → Practicing（开口练过）→ Developing（独立用对）→ Familiar（跨 3 天以上正确使用）</div>
  `;
}

/* ---------- 词条详情与主动练习 ---------- */
const wordModal = { id: null, hideExample: false, active: false, startedAt: 0, timerId: null, recording: false, result: null, transcript: '', sec: 0 };

function openWordModal(id) {
  const w = findWord(id);
  if (!w) return;
  wordModal.id = id;
  wordModal.hideExample = false;
  wordModal.active = false;
  wordModal.startedAt = 0;
  wordModal.recording = false;
  wordModal.result = null;
  wordModal.transcript = '';
  wordModal.sec = 0;
  renderWordModal();
}

function stopWordTimers() {
  if (wordModal.timerId) { clearInterval(wordModal.timerId); wordModal.timerId = null; }
}

function renderWordModal() {
  const w = findWord(wordModal.id);
  if (!w) { closeModal(); return; }
  const isCluster = w.type === 'cluster';
  const content = isCluster
    ? `<div class="row" style="margin-bottom:6px"><span class="tag t-gray">Word Cluster</span>${statusBadge(w.status)}</div>
       <div style="font-family:Georgia,serif;font-size:24px;line-height:1.25">${esc(w.title)}</div>
       <div class="muted" style="margin:4px 0 12px">${esc(w.zh)}</div>
       ${w.items.map(it => `<div class="item-line">${playBtn(it.en)}<span class="txt"><b>${esc(it.en)}</b><span>${esc(it.zh)}</span></span></div>`).join('')}`
    : `<div class="row" style="margin-bottom:6px"><span class="tag t-blue">Sentence Pattern</span>${statusBadge(w.status)}</div>
       <div class="pattern-struct" style="font-size:22px">${esc(w.structure)}</div>
       <div class="pattern-parts">${(w.parts || []).map(p => `<span>${esc(p)}</span>`).join('')}</div>
       <div class="muted" style="margin:4px 0 4px">${esc(w.zh)}</div>
       <div class="small"><b>使用场景：</b>${esc(w.scene)}</div>`;

  const exampleBlock = wordModal.hideExample
    ? `<div class="ex-line" style="justify-content:space-between"><span class="ex-t"><i>Example</i><span class="muted">例句已隐藏，先试着自己开口造句</span></span><button class="link-btn" data-act="reveal-example">显示例句</button></div>`
    : `<div class="ex-line">${playBtn(w.example)}<span class="ex-t"><i>Example</i>${esc(w.example)}</span></div>`;

  const practicing = wordModal.active;
  const practiceBox = practicing ? `
    <div class="practice-box">
      <h4>主动造句练习</h4>
      <div class="small muted">不看例句，用「${esc(isCluster ? w.title : w.structure)}」说一个符合自己语境的句子。</div>
      <textarea class="edit-area" style="min-height:84px;margin-top:8px" id="practiceText" data-input="practice-text" placeholder="点击录音后自动填入文字，也可以直接在这里输入英文句子…">${esc(wordModal.transcript)}</textarea>
      <div class="row" style="margin-top:8px;gap:8px">
        <button class="btn btn-sm ${wordModal.recording ? 'btn-accent' : ''}" data-act="practice-rec">${wordModal.recording ? '停止录音' : '开始录音造句'}</button>
        <span class="wave" id="practiceWave" style="max-width:120px;height:24px">${'<i></i>'.repeat(16)}</span>
        <span class="small muted" id="practiceTimer">${fmtClock(wordModal.sec + (wordModal.startedAt ? (Date.now() - wordModal.startedAt) / 1000 : 0))}</span>
        <span class="spacer"></span>
        <button class="btn btn-sm btn-primary" data-act="submit-practice">提交判断</button>
      </div>
      ${wordModal.result ? renderPracticeResult(wordModal.result) : ''}
    </div>` : `
    <div class="practice-box">
      <h4>主动造句练习</h4>
      <div class="small muted">阅读例句不算掌握。隐藏例句后独立说出一个正确的句子，才算一次主动使用。</div>
      <div class="practice-actions"><button class="btn btn-sm btn-primary" data-act="start-practice">隐藏例句，开始练习</button></div>
    </div>`;

  const history = w.practices.length
    ? `<div class="sec-title"><span class="dot"></span>历史练习记录（${w.practices.length}）</div>
       <div>${w.practices.slice().reverse().map(p => `
         <div class="practice-item">
           <div class="pd">${esc(p.date)} · ${fmtDur(p.sec || 0)}</div>
           <div>${esc(p.transcript)}<span class="pv ${p.verdict === 'correct' ? 't-ok' : (p.verdict === 'almost' ? 't-warn' : 't-bad')}">${p.verdict === 'correct' ? '正确' : (p.verdict === 'almost' ? '接近' : '待改进')}</span></div>
         </div>`).join('')}</div>`
    : `<div class="small muted" style="margin-top:10px">还没有练习记录。</div>`;

  openModal(`
    <div class="modal-h"><h3>${isCluster ? 'Word Cluster' : 'Sentence Pattern'}</h3><button class="modal-close" data-act="close-modal" aria-label="关闭">×</button></div>
    <div class="modal-b">
      ${content}
      <div style="margin-top:10px">${exampleBlock}</div>
      ${w.userExample ? `<div class="user-ex"><i>你当天说</i>${esc(w.userExample)}</div>` : ''}
      ${practiceBox}
      ${history}
      <div class="small muted" style="margin-top:12px">状态规则：New → Practicing（开口练过）→ Developing（独立用对 1 次）→ Familiar（跨 3 天以上正确使用 3 次）</div>
    </div>
  `);
  if (wordModal.timerId) clearInterval(wordModal.timerId);
  if (practicing && wordModal.startedAt) {
    wordModal.timerId = setInterval(() => {
      const el = $('#practiceTimer');
      if (!el) return;
      const s = wordModal.sec + (Date.now() - wordModal.startedAt) / 1000;
      el.textContent = fmtClock(s);
    }, 500);
  }
}

function renderPracticeResult(r) {
  const label = r.verdict === 'correct' ? '用对了，已记入一次主动使用' : (r.verdict === 'almost' ? '接近正确，看看下面的提示' : '还需要再试一次');
  return `
    <div class="verdict ${r.verdict === 'retry' ? 'verdict-warn' : (r.verdict === 'almost' ? 'verdict-warn' : 'verdict-ok')}">
      <b>${label}</b>
      <ul style="margin:6px 0 0;padding-left:18px">${r.checks.map(c => `<li>${c.ok ? '✓' : '✗'} ${esc(c.text)}</li>`).join('')}</ul>
    </div>`;
}

async function startPractice() {
  wordModal.hideExample = true;
  wordModal.active = true;
  wordModal.startedAt = Date.now();
  wordModal.sec = 0;
  wordModal.result = null;
  wordModal.transcript = '';
  renderWordModal();
}

function stopPracticeTimer() {
  wordModal.sec = wordModal.sec + (Date.now() - wordModal.startedAt) / 1000;
  wordModal.startedAt = 0;
}

async function togglePracticeRec() {
  if (!wordModal.recording) {
    if (!Recorder.isSupported()) { toast('当前浏览器不支持录音，可直接输入文字'); return; }
    try {
      SpeechIn.reset();
      await Recorder.start($('#practiceWave'));
      wordModal.recording = true;
      if (SpeechIn.supported) {
        SpeechIn.onUpdate = (final, interim) => {
          const ta = $('#practiceText');
          if (ta) ta.value = [final, interim].filter(Boolean).join(' ');
        };
        SpeechIn.start();
      }
      // 只更新按钮，不重绘弹层，避免打断波形
      const btn = $('[data-act="practice-rec"]');
      if (btn) { btn.textContent = '停止录音'; btn.classList.add('btn-accent'); }
    } catch (e) {
      toast('无法开始录音：' + (e && e.message ? e.message : e));
    }
  } else {
    const srFinal = SpeechIn.finalText.trim();
    SpeechIn.stop();
    wordModal.recording = false;
    await Recorder.stop();
    const ta = $('#practiceText');
    if (ta) wordModal.transcript = ta.value.trim();
    else if (srFinal) wordModal.transcript = [wordModal.transcript, srFinal].filter(Boolean).join(' ').trim();
    if (!SpeechIn.supported) toast('当前浏览器不支持语音转写，请在文本框手动输入句子');
    renderWordModal();
  }
}

function submitPractice() {
  const w = findWord(wordModal.id);
  if (!w) return;
  const ta = $('#practiceText');
  const text = (ta ? ta.value : wordModal.transcript || '').trim();
  if (!text) { toast('请先录音或输入一个英文句子'); return; }
  if (wordModal.recording) { toast('请先停止录音'); return; }
  const sec = wordModal.sec + (wordModal.startedAt ? (Date.now() - wordModal.startedAt) / 1000 : 0);
  const result = evaluatePractice(w, text);
  applyPractice(w, result, Math.max(5, sec));
  logTime('vocab', Math.max(5, sec), w.type === 'cluster' ? '词群练习' : '句式练习', today());
  stopPracticeTimer();
  wordModal.sec = 0;
  wordModal.result = result;
  wordModal.transcript = text;
  saveState();
  renderWordModal();
  if (ui.route === 'words') renderWords();
  toast('已保存练习记录');
}

/* =========================================================
   History 视图
   ========================================================= */
function renderHistory() {
  const view = $('#view');
  view.innerHTML = `
    <div class="page-head">
      <h1>History</h1>
      <p>每一次表达都完整保留：原文、修正、评估、词群、金句与时长</p>
    </div>
    <div class="search-row">
      <input class="search-input" id="histSearch" data-input="history-search" placeholder="搜索历史记录（英文关键词）" value="${esc(ui.history.q)}">
      <button class="btn btn-sm" data-act="clear-search">清空</button>
    </div>
    <div id="histList"></div>
    <div class="footer-note">原始音频不保存，只保留文字与评估结果。</div>
  `;
  renderHistoryList();
}

function renderHistoryList() {
  const box = $('#histList');
  if (!box) return;
  const q = ui.history.q.trim().toLowerCase();
  let list = state.sessions.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  if (q) list = list.filter(s => ((s.edited || '') + ' ' + (s.raw || '')).toLowerCase().includes(q));
  if (!list.length) {
    box.innerHTML = `<div class="empty"><b>${q ? '没有匹配的记录' : '还没有表达记录'}</b>${q ? '换一个关键词试试。' : '去 Speak 开始第一次自由表达吧。'}</div>`;
    return;
  }
  const byDate = {};
  list.forEach(s => { (byDate[s.date] = byDate[s.date] || []).push(s); });
  const dates = Object.keys(byDate).sort((a, b) => b.localeCompare(a));
  box.innerHTML = dates.map(d => `
    <div class="hist-date">${esc(fmtDateCN(d))} · ${d === today() ? '今天' : (d === dateStr(new Date(Date.now() - 86400000)) ? '昨天' : '')}</div>
    ${byDate[d].map(s => `
      <div class="hist-item" data-act="open-session" data-id="${s.id}">
        <div class="hist-top">
          <span class="ht">${s.round === 2 ? '第二次表达' : '自由表达'}</span>
          ${s.round === 2 ? '<span class="tag t-blue">Round 2</span>' : ''}
          ${s.comparison ? '<span class="tag t-purple">有对比</span>' : ''}
          <span class="hm">
            ${s.assessment && s.assessment.overall != null ? `<span class="score-pill">发音 ${s.assessment.overall}</span>` : ''}
            <span>${fmtDur(s.durationSec || 0)}</span>
          </span>
        </div>
        <div class="hist-text">${esc(s.edited || s.raw || '（无文字）')}</div>
        ${s.quote ? `<div class="hist-quote">“${esc(s.quote.en)}”</div>` : ''}
      </div>`).join('')}
  `).join('');
}

function openSessionModal(id) {
  const s = findSession(id);
  if (!s) return;
  const clusters = (s.clusterIds || []).map(wid => findWord(wid)).filter(Boolean);
  const pattern = s.patternId ? findWord(s.patternId) : null;
  const parent = s.parentId ? findSession(s.parentId) : null;
  openModal(`
    <div class="modal-h">
      <h3>${s.round === 2 ? '第二次表达' : '自由表达'} · ${esc(fmtDateCN(s.date))}</h3>
      <button class="modal-close" data-act="close-modal" aria-label="关闭">×</button>
    </div>
    <div class="modal-b">
      <div class="row small muted" style="margin-bottom:10px">
        <span>时长 ${fmtDur(s.durationSec || 0)}</span>
        ${s.assessment && s.assessment.overall != null ? `<span>· 发音综合 ${s.assessment.overall}</span>` : ''}
        <span>· 轮次 ${s.round === 2 ? '第二次' : '第一次'}</span>
      </div>
      ${s.assessment ? `<div class="card" style="box-shadow:none;padding:14px">${assessmentHTML(s.assessment)}</div>` : ''}
      <div class="sec-title"><span class="dot"></span>原始转录</div>
      <div class="transcript-box" style="min-height:auto;max-height:140px">${esc(s.raw || '（无）')}</div>
      <div class="sec-title"><span class="dot"></span>录音</div>
      <div id="histAudioSlot" class="small muted">正在读取录音…</div>
      <div class="sec-title"><span class="dot"></span>修正版</div>
      <div class="transcript-box" style="min-height:auto;max-height:140px">${esc(s.edited || '（无）')}</div>
      ${s.quote ? `<div class="sec-title"><span class="dot"></span>Daily Quote</div>${quoteCardHTML(s.quote)}` : ''}
      ${clusters.length ? `<div class="sec-title"><span class="dot"></span>当天词群</div>
        <div class="row">${clusters.map(c => `<button class="btn btn-sm" data-act="open-word" data-id="${c.id}">${esc(c.title)} ${statusBadge(c.status)}</button>`).join('')}</div>` : ''}
      ${pattern ? `<div class="sec-title"><span class="dot"></span>当天句式</div>
        <div class="row"><button class="btn btn-sm" data-act="open-word" data-id="${pattern.id}">${esc(pattern.structure)} ${statusBadge(pattern.status)}</button></div>` : ''}
      ${s.comparison ? comparisonHTML(s.comparison) : ''}
      ${parent ? `<div class="row" style="margin-top:10px"><button class="btn btn-sm" data-act="open-session" data-id="${parent.id}">查看第一次表达</button></div>` : ''}
      <div class="row" style="margin-top:18px;justify-content:space-between">
        <div class="row">
          <button class="btn btn-sm btn-danger" data-act="delete-session" data-id="${s.id}">删除这条记录</button>
          ${s.round === 1 && (s.edited || s.raw || '').trim() ? `<button class="btn btn-sm" data-act="regen-learning" data-id="${s.id}">按原文重新提炼词群</button>` : ''}
        </div>
        <button class="btn btn-sm" data-act="close-modal">关闭</button>
      </div>
    </div>
  `);
  mountAudio(s.id, 'histAudioSlot');
}

async function deleteSession(id) {
  const s = findSession(id);
  if (!s) return;
  const ok = await confirmDialog({ title: '删除这条记录？', body: '将同时删除该次表达对应的评估、词群/句式与时长记录，且无法恢复。', okText: '删除', danger: true });
  if (!ok) return;
  state.sessions = state.sessions.filter(x => x.id !== id);
  state.words = state.words.filter(w => w.sessionId !== id);
  state.timeLogs = state.timeLogs.filter(t => t.ref !== id);
  saveState();
  AudioDB.del(id);
  closeModal();
  toast('已删除');
  renderRoute();
}

/* =========================================================
   Progress 视图
   ========================================================= */
const METRIC_LABEL = { total: 'Total Learning Time', speaking: 'Speaking Time', vocab: 'Vocabulary Practice Time' };

function renderProgress() {
  const view = $('#view');
  const [y, m] = ui.progress.ym.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const perDay = [];
  for (let d = 1; d <= daysInMonth; d++) {
    perDay.push(dayTotals(`${y}-${pad2(m)}-${pad2(d)}`));
  }
  const metric = ui.progress.metric;
  const values = perDay.map(t => t[metric]);
  const max = Math.max(1, ...values);
  const totals = monthTotal(ui.progress.ym, 'total');
  const todayDS = today();

  const bars = perDay.map((t, i) => {
    const day = i + 1;
    const v = t[metric];
    const h = v > 0 ? Math.max(3, Math.round((v / max) * 100)) : 0;
    const ds = `${y}-${pad2(m)}-${pad2(day)}`;
    const showLabel = (day === 1 || day % 5 === 0) ? day : '';
    return `<div class="bar-col ${ds === todayDS ? 'today' : ''} ${ui.progress.selectedDay === day ? 'sel' : ''}" data-act="day" data-day="${day}" title="${m}月${day}日 · ${fmtDur(v)}">
      <div class="bar ${v === 0 ? 'zero' : ''}" style="height:${h}%"></div>
      <div class="bar-day">${showLabel}</div>
    </div>`;
  }).join('');

  let detail;
  if (ui.progress.selectedDay) {
    const d = ui.progress.selectedDay;
    const t = perDay[d - 1] || { speaking: 0, vocab: 0, total: 0 };
    detail = `<span><b>${m} 月 ${d} 日</b></span><span>口语 <b>${fmtDur(t.speaking)}</b></span><span>词汇练习 <b>${fmtDur(t.vocab)}</b></span><span>合计 <b>${fmtDur(t.total)}</b></span>`;
  } else {
    detail = `<span class="muted">点击某一天查看当天各项时长</span>`;
  }

  view.innerHTML = `
    <div class="page-head">
      <h1>Progress</h1>
      <p>按自然月统计 · 口语时长与词汇练习时长分开计算 · 暂停与播放不计时</p>
    </div>
    <div class="prog-top">
      <div class="month-nav">
        <button data-act="month-prev" aria-label="上个月">‹</button>
        <span>${y} 年 ${m} 月</span>
        <button data-act="month-next" aria-label="下个月">›</button>
      </div>
      <span class="spacer"></span>
      <div class="seg">
        <button class="${metric === 'total' ? 'active' : ''}" data-act="metric" data-metric="total">Total</button>
        <button class="${metric === 'speaking' ? 'active' : ''}" data-act="metric" data-metric="speaking">Speaking</button>
        <button class="${metric === 'vocab' ? 'active' : ''}" data-act="metric" data-metric="vocab">Vocabulary</button>
      </div>
    </div>
    <div class="stat-cards">
      <div class="stat-card"><div class="sl">Monthly Speaking Time</div><div class="sv">${Math.floor(totals.speaking / 60)}<small>分钟</small></div><div class="small muted">${fmtDur(totals.speaking)}</div></div>
      <div class="stat-card"><div class="sl">Monthly Vocabulary Practice Time</div><div class="sv">${Math.floor(totals.vocab / 60)}<small>分钟</small></div><div class="small muted">${fmtDur(totals.vocab)}</div></div>
      <div class="stat-card"><div class="sl">Monthly Total Learning Time</div><div class="sv">${Math.floor(totals.total / 60)}<small>分钟</small></div><div class="small muted">${fmtDur(totals.total)}</div></div>
    </div>
    <div class="chart-wrap">
      <div class="row" style="margin-bottom:4px">
        <b style="font-size:13.5px">${METRIC_LABEL[metric]}</b>
        <span class="small muted">每日</span>
      </div>
      ${values.some(v => v > 0) ? `<div class="chart">${bars}</div>` : `<div class="chart-empty">这个月还没有练习记录</div>`}
      <div class="chart-detail">${detail}</div>
    </div>
    <div class="footer-note">时长按 Asia/Shanghai 自然日与自然月统计；发音评估查看、示范音播放不计入时长。</div>
  `;
}

function shiftMonth(delta) {
  const [y, m] = ui.progress.ym.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  ui.progress.ym = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  ui.progress.selectedDay = null;
  renderProgress();
}

/* =========================================================
   设置与数据管理
   ========================================================= */
function openSettings() {
  openModal(`
    <div class="modal-h"><h3>设置与说明</h3><button class="modal-close" data-act="close-modal" aria-label="关闭">×</button></div>
    <div class="modal-b">
      <div class="banner banner-info">这是<b>本地演示版</b>：所有数据保存在当前浏览器（localStorage），不会上传到服务器。换设备或清除浏览器数据会丢失，可用"导出数据"备份。</div>
      <div class="small" style="line-height:1.85;color:#4b4034">
        <b>真实能力：</b>浏览器录音（含录音本地留存、回放、下载）、暂停/恢复、计时、真实音频特征分析、浏览器语音识别（实时转写）、浏览器语音朗读（TTS）。<br>
        <b>演示替代：</b>发音评分、词群/句式/金句、两次表达对比均由本地规则生成，不是专业发音评测或大模型输出。正式版将接入 Azure 发音评估、LLM 与服务端 TTS，并把 API Key 保存在服务端。
      </div>
      <div class="banner banner-info" style="margin-top:12px">录音文件保存在本机浏览器的 IndexedDB 里（不上传服务器），用于回放核对和补写文字。不想保留可以随时删除单条录音，或点下面「清空所有录音」。</div>
      <div class="row" style="margin-top:12px">
        <button class="btn btn-sm" data-act="clear-audio">清空所有录音</button>
      </div>
      <div class="row" style="margin-top:16px">
        <button class="btn btn-sm" data-act="export">导出数据 (JSON)</button>
        <button class="btn btn-sm btn-danger" data-act="clear-all">清空所有数据</button>
      </div>
    </div>`);
}

async function clearAllAudio() {
  const ok = await confirmDialog({ title: '清空所有录音？', body: '将删除本机保存的全部录音文件，文字记录和词群会保留。', okText: '清空录音', danger: true });
  if (!ok) return;
  await AudioDB.clear();
  closeModal();
  toast('录音已全部清空');
  renderRoute();
}

async function doClearAll() {
  const ok = await confirmDialog({ title: '清空所有数据？', body: '将删除本浏览器中保存的全部表达记录、词库与时长统计，无法恢复。', okText: '全部清空', danger: true });
  if (!ok) { openSettings(); return; }
  state = defaultState();
  state.prefs.seeded = true;
  saveState();
  AudioDB.clear();
  closeModal();
  resetSpeak('round1');
  renderRoute();
  toast('已清空');
}

function doExport() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `say-something-demo-${today()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('已导出 JSON 文件');
}

/* =========================================================
   交互事件
   ========================================================= */
function setPeekPanel(name) {
  ui.speak.panel = (name === 'none' || ui.speak.panel === name) ? null : name;
  const panel = $('#peekPanel');
  if (!panel) { renderSpeak(); return; }
  const cur = ui.speak.panel;
  panel.classList.toggle('hidden', !cur);
  if (cur === 'topics') {
    panel.innerHTML = `
      <div class="peek-head"><b>Not sure what to talk about?</b><button class="peek-close" data-act="peek" data-panel="none" aria-label="收起">×</button></div>
      <div class="hint small muted" style="margin-bottom:8px">选一个当起点，也可以什么都不选直接说。</div>
      ${TOPICS.map(g => `<div class="topic-group"><div class="gname">${esc(g.group)}</div><div class="topic-chips">${g.items.map(t => `<button class="topic-chip ${speak.topic === t ? 'on' : ''}" data-act="topic" data-topic="${esc(t)}">${esc(t)}</button>`).join('')}</div></div>`).join('')}`;
  } else if (cur === 'guide') {
    panel.innerHTML = `
      <div class="peek-head"><b>Storytelling Guide</b><button class="peek-close" data-act="peek" data-panel="none" aria-label="收起">×</button></div>
      <div class="guide-compact">${GUIDE.map(g => `<div class="gc-item"><b>${esc(g.name)}</b><span>${esc(g.q)}</span></div>`).join('')}</div>`;
  }
  $$('.peek-btn').forEach(b => b.classList.toggle('on', b.dataset.panel === cur));
}

function selectTopic(topic) {
  speak.topic = speak.topic === topic ? '' : topic;
  $$('.topic-chip').forEach(c => c.classList.toggle('on', c.dataset.topic === speak.topic));
  const hint = $('#topicHint');
  if (hint) {
    hint.style.display = speak.topic ? '' : 'none';
    hint.innerHTML = speak.topic ? `当前话题：<b>${esc(speak.topic)}</b>（不强制，可忽略）` : '';
  }
}

function restoreDraft() {
  const d = readDraft();
  if (!d) { renderSpeak(); return; }
  speak.mode = d.mode || 'round1';
  speak.parentId = d.parentId || null;
  speak.topic = d.topic || '';
  speak.text = d.text || '';
  speak.baseElapsed = d.elapsedSec || 0;
  speak.restored = true;
  speak.phase = 'idle';
  renderSpeak();
  toast('已恢复文字与计时，点击麦克风可继续');
}

function saveEdit(id) {
  const s = findSession(id);
  if (!s) return;
  const ta = $('#editTranscript');
  s.edited = ta ? ta.value : s.edited;
  s.rewrite = rewriteText(s.edited || s.raw || '');
  saveState();
  const hint = $('#editHint');
  if (hint) hint.textContent = '已保存，原始转录保持不变';
  toast('修正已保存，修改建议已更新');
  renderSpeak();
}

/* 没有转写文字时，在结果页补写内容 */
function fillTranscript(id) {
  const s = findSession(id);
  if (!s) return;
  const ta = $('#fillTranscript');
  const text = ta ? ta.value.trim() : '';
  if (!text) { toast('先写一两句吧'); return; }
  s.raw = text;
  s.edited = text;
  s.rewrite = rewriteText(text);
  s.phrases = extractUserPhrases(text);
  if (s.round === 1) {
    state.words = state.words.filter(w => w.sessionId !== s.id);
    s.clusterIds = []; s.patternId = null; s.quote = null;
    createDailyLearning(s);
  }
  saveState();
  renderSpeak();
  toast('已生成修改建议与学习内容');
}

function copySessionText(id) {
  const s = findSession(id);
  if (!s) return;
  const text = s.edited || s.raw || '';
  if (!text) return;
  const done = () => toast('原文已复制');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
  } else fallbackCopy(text, done);
}
function copyForAI(id) {
  const s = findSession(id);
  if (!s) return;
  const text = (s.edited || s.raw || '').trim();
  if (!text) { toast('先补上文字再复制'); return; }
  const prompt = `我在练习英语口语。下面这段是我今天的口语原文，请只基于这段内容回答：

1. 指出语法和用词上的问题，并给出保留我原意的修改版本；
2. 提炼 3 个高价值词群（英文标题、常见搭配、中文含义、自然口语例句）；
3. 提炼 1 个我能复用的句式（结构、拆解、中文解释、例句）；
4. 不要添加我没说过的观点。

原文：
"""
${text}
"""`;
  const done = () => toast('已复制，可直接粘贴到任意 AI 里');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(prompt).then(done).catch(() => fallbackCopy(prompt, done));
  } else fallbackCopy(prompt, done);
}

async function deleteAudio(id, slotId) {
  await AudioDB.del(id);
  toast('录音已删除');
  if (slotId) mountAudio(id, slotId);
}

function fallbackCopy(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); done(); } catch (e) { toast('复制失败，请手动选中复制'); }
  ta.remove();
}

/* 根据用户修正后的文本重新生成当天的词群、句式与金句 */
function regenLearning(id) {
  const s = findSession(id);
  if (!s || s.round !== 1) return;
  const oldWords = [...(s.clusterIds || []), s.patternId].filter(Boolean).map(findWord).filter(Boolean);
  if (oldWords.some(w => w.practices && w.practices.length)) {
    toast('当天的词群已有练习记录，保留现有内容');
    return;
  }
  state.words = state.words.filter(w => w.sessionId !== s.id);
  s.clusterIds = [];
  s.patternId = null;
  s.quote = null;
  createDailyLearning(s);
  saveState();
  if (speak.phase === 'result' && speak.resultId === s.id) {
    renderSpeak();
  } else {
    const inModal = !!$('#modalRoot').innerHTML;
    if (inModal) { closeModal(); renderRoute(); }
    else renderRoute();
  }
  toast('已按原文重新提炼词群与句式');
}

function startRound2(id) {
  resetSpeak('round2', id);
  renderSpeak();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function handleAction(act, el, e) {
  switch (act) {
    case 'mic':
      if (speak.phase === 'idle') startRecording();
      else if (speak.phase === 'recording') pauseRecording();
      else if (speak.phase === 'paused') resumeRecording();
      break;
    case 'start': startRecording(); break;
    case 'pause': pauseRecording(); break;
    case 'resume': resumeRecording(); break;
    case 'restart': restartRecording(); break;
    case 'end': endRecording(); break;
    case 'peek': setPeekPanel(el.dataset.panel); break;
    case 'topic': selectTopic(el.dataset.topic); break;
    case 'restore-draft': restoreDraft(); break;
    case 'discard-draft': clearDraft(); speak.restored = true; renderSpeak(); toast('已丢弃草稿'); break;
    case 'save-edit': saveEdit(el.dataset.id); break;
    case 'regen-learning': regenLearning(el.dataset.id); break;
    case 'fill-transcript': fillTranscript(el.dataset.id); break;
    case 'copy-text': copySessionText(el.dataset.id); break;
    case 'copy-ai': copyForAI(el.dataset.id); break;
    case 'del-audio': deleteAudio(el.dataset.id, el.dataset.slot); break;
    case 'clear-audio': clearAllAudio(); break;
    case 'start-round2': startRound2(el.dataset.id); break;
    case 'new-session': resetSpeak('round1'); renderSpeak(); window.scrollTo({ top: 0, behavior: 'smooth' }); break;
    case 'go-history': location.hash = '#/history'; break;
    case 'go-words': location.hash = '#/words'; break;
    case 'open-session': closeModal(); openSessionModal(el.dataset.id); break;
    case 'open-word': stopWordTimers(); closeModal(); openWordModal(el.dataset.id); break;
    case 'close-modal': stopWordTimers(); closeModal(); break;
    case 'modal-mask': if (e.target === el) { stopWordTimers(); closeModal(); } break;
    case 'word-tab': ui.words.tab = el.dataset.tab; renderWords(); break;
    case 'month-prev': shiftMonth(-1); break;
    case 'month-next': shiftMonth(1); break;
    case 'metric': ui.progress.metric = el.dataset.metric; renderProgress(); break;
    case 'day': ui.progress.selectedDay = Number(el.dataset.day); renderProgress(); break;
    case 'settings': openSettings(); break;
    case 'clear-all': doClearAll(); break;
    case 'export': doExport(); break;
    case 'delete-session': deleteSession(el.dataset.id); break;
    case 'start-practice': startPractice(); break;
    case 'reveal-example': wordModal.hideExample = false; renderWordModal(); break;
    case 'practice-rec': togglePracticeRec(); break;
    case 'submit-practice': submitPractice(); break;
    case 'clear-search': ui.history.q = ''; renderHistory(); break;
    case 'confirm-ok': break;
    default: break;
  }
}

function onClick(e) {
  const sp = e.target.closest('[data-speak]');
  if (sp) {
    e.preventDefault();
    e.stopPropagation();
    playSpeech(sp.dataset.speak);
    return;
  }
  const el = e.target.closest('[data-act]');
  if (!el) return;
  handleAction(el.dataset.act, el, e);
}

function onInput(e) {
  const t = e.target;
  if (!t || !t.dataset) return;
  if (t.dataset.input === 'history-search') {
    ui.history.q = t.value;
    renderHistoryList();
  } else if (t.dataset.input === 'practice-text') {
    wordModal.transcript = t.value;
  }
}

/* =========================================================
   路由与启动
   ========================================================= */
const ui = {
  route: 'speak',
  speak: { panel: null },
  words: { tab: 'cluster' },
  history: { q: '' },
  progress: { ym: today().slice(0, 7), metric: 'total', selectedDay: null }
};

function renderRoute() {
  if ($('#modalRoot').innerHTML) { stopWordTimers(); closeModal(); }
  if (ui.route === 'speak' && (speak.phase === 'recording' || speak.phase === 'paused')) {
    // 离开 Speak 时先暂停并保存草稿
    pauseRecording();
  }
  const hash = (location.hash || '#/speak').replace(/^#\/?/, '');
  const route = hash.split('/')[0] || 'speak';
  ui.route = ['speak', 'words', 'history', 'progress'].includes(route) ? route : 'speak';
  $$('.nav-desktop a, .nav-mobile a').forEach(a => a.classList.toggle('active', a.dataset.nav === ui.route));
  if (ui.route === 'speak') renderSpeak();
  else if (ui.route === 'words') renderWords();
  else if (ui.route === 'history') renderHistory();
  else if (ui.route === 'progress') renderProgress();
  window.scrollTo({ top: 0 });
}

function init() {
  window.addEventListener('hashchange', renderRoute);
  document.addEventListener('click', onClick);
  document.addEventListener('input', onInput);
  window.addEventListener('beforeunload', () => {
    if (speak.phase === 'recording' || speak.phase === 'paused') maybeSaveDraft(true);
  });
  if (!location.hash) location.hash = '#/speak';
  renderRoute();
  // 注册 service worker，让「添加到主屏幕 / 安装应用」可用（仅 https 与 localhost 生效）
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => { /* 安装提示不可用时静默忽略 */ });
    });
  }
  // 离开页面时停止语音朗读
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && window.speechSynthesis) { /* 允许继续播放，不做处理 */ }
  });
}

init();






