(() => {
  'use strict';

  const TERMS = {
    'CSS Custom Highlight API': {
      gemini_nano: '浏览器在绘制层直接给文本 Range 加样式的原生接口。不用往网页里塞 <span>，不会破坏 React 或 Vue 的水合结构。',
      wiki_mdn: 'MDN 标准文档：通过 CSS.highlights 注册 Highlight 对象，并用 ::highlight() 伪元素着色，Chrome 140+ 新增 highlightsFromPoint() 命中检测。',
      refPageId: 'doc-highlight-api',
    },
    'highlightsFromPoint': {
      gemini_nano: '按鼠标点击的 (x, y) 坐标直接反查命中的自定义高亮，省掉了遍历所有 Range.getClientRects() 的手写计算，也兼容 Shadow DOM。',
      wiki_mdn: 'CSS.highlights.highlightsFromPoint(x, y) 已于 Chrome 140 稳定发布，返回该坐标下的自定义高亮及对应 Range 列表。',
      refPageId: 'doc-highlight-api',
    },
    'Gemini Nano': {
      gemini_nano: 'Chrome 内置的端侧轻量大模型，直接跑在本机 GPU 上。适合做 200 字上下文的术语解释和摘要，零 API 费用且原文不出本机。',
      wiki_mdn: 'Chrome Built-in AI 底座模型：桌面端要求 Win 10+/macOS 13+、至少 22 GB 可用磁盘与 4 GB 显存；通过 LanguageModel 和 Summarizer API 调用。',
      refPageId: 'doc-builtin-ai',
    },
    'Summarizer API': {
      gemini_nano: '专门用来压缩长文本或汇总笔记的任务型端侧接口，支持 key-points、tl-dr 等格式，不用自己反复调试 Prompt。',
      wiki_mdn: 'Chrome 138 桌面稳定版已上线 window.Summarizer，调用前需检查 availability() 状态并在用户手势内触发首次模型下载。',
      refPageId: 'doc-builtin-ai',
    },
    'Service Worker 休眠': {
      gemini_nano: 'Manifest V3 后台脚本在空闲约 30 秒后会被浏览器强制回收。如果把 tabId 到思维链节点的映射只放 JS 变量里，下一跳就会丢链。',
      wiki_mdn: 'Chrome MV3 指南：运行态临时状态应存入 chrome.storage.session（10 MB 配额），长期数据存入 IndexedDB，避免依赖内存全局变量。',
      refPageId: 'doc-sw-lifecycle',
    },
    'chrome.search.query': {
      gemini_nano: '直接调用用户在 Chrome 里设置的默认搜索引擎来查词，同时支持传入目标 tabId，不用插件自己硬编码 Google 或 Bing URL。',
      wiki_mdn: 'Chrome 扩展 API：chrome.search.query({ text, tabId }) 与 disposition 参数互斥，配合先 create → group → search 可消除成组竞态。',
      refPageId: 'doc-tabgroups-search',
    },
    'Closed Shadow DOM': {
      gemini_nano: '把插件的悬浮释义卡放进完全隔离的样式沙盒里，既不被宿主网页的 CSS 弄乱，也不让宿主脚本轻易改写卡片内容。',
      wiki_mdn: '通过 element.attachShadow({ mode: "closed" }) 创建隔离根节点，适合注入第三方网页的扩展浮层组件。',
      refPageId: 'doc-shadow-dom',
    },
    'storage.session': {
      gemini_nano: '仅存在于当前浏览器会话的内存级扩展存储。读写快、不落盘，专门用来扛过 Service Worker 的 30 秒自动休眠。',
      wiki_mdn: 'Chrome 112+ 起 chrome.storage.session 提供约 10 MB 配额，默认不向 Content Script 暴露以保护安全。',
      refPageId: 'doc-storage',
      sources: [
        { label: 'Chrome storage API', pageId: 'doc-storage' },
      ],
    },
    'KV Cache': {
      gemini_nano: '大模型自回归生成时把历史 token 的 Key/Value 向量缓存在显存里，避免每生成一个字都重算前面全部上下文。',
      wiki_mdn: 'Transformer 推理核心内存开销：长上下文和高并发下 KV Cache 占用常超过权重本身，是 PagedAttention 优化的直接对象。',
      refPageId: 'doc-paged-attention',
      sources: [
        { label: 'PagedAttention 论文解读', pageId: 'doc-paged-attention' },
        { label: 'Speculative Decoding', pageId: 'doc-speculative' },
      ],
    },
    'PagedAttention': {
      gemini_nano: '借用操作系统虚拟内存分页思路管理 KV Cache，把连续显存切成分页按需分配，大幅降低长短不一请求造成的显存碎片。',
      wiki_mdn: 'vLLM 核心论文（arXiv:2309.06180）：将 KV Cache 显存浪费从 60%+ 降到 4% 以内，显著提升并发吞吐。',
      refPageId: 'doc-paged-attention',
      sources: [
        { label: 'arXiv:2309.06180 摘要', pageId: 'doc-paged-attention' },
      ],
    },
    'Speculative Decoding': {
      gemini_nano: '先用一个小模型快速猜出几个候选 token，再让大模型一次前向并行验证，在不改变输出分布的前提下加速解码。',
      wiki_mdn: '投机解码推理加速技术：特别适合端侧或内存带宽受限场景，典型场景可带来 1.8×–3× 的 token/s 提升。',
      refPageId: 'doc-speculative',
      sources: [
        { label: '投机解码原理页', pageId: 'doc-speculative' },
        { label: 'PagedAttention 论文解读', pageId: 'doc-paged-attention' },
      ],
    },
    'FP8 量化': {
      gemini_nano: '把模型权重或激活值压缩到 8 位浮点格式，相比 FP16 几乎减半显存占用并成倍提升 Hopper/Blackwell 吞吐。',
      wiki_mdn: '现代推理常用低精度格式（E4M3 / E5M2）：配合校准可在几乎无损精度的情况下降低显存带宽压力。',
      refPageId: 'doc-paged-attention',
      sources: [
        { label: '显存与推理优化笔记', pageId: 'doc-paged-attention' },
      ],
    },
    '收益率曲线倒挂': {
      gemini_nano: '短端国债收益率高于长端国债收益率的反常形态，通常反映市场预期短期利率高企但未来经济放缓甚至降息。',
      wiki_mdn: '宏观债市经典指标（如 2Y–10Y 利差转负）：历史上常领先经济衰退，但也受央行缩表与期限溢价影响。',
      refPageId: 'doc-basis-trade',
      sources: [
        { label: '基差交易与债市利差', pageId: 'doc-basis-trade' },
      ],
    },
    '基差交易': {
      gemini_nano: '做多现券国债同时做空对应国债期货，押注两者收敛利差并通过回购市场加杠杆放大微薄无风险收益的对冲策略。',
      wiki_mdn: 'Treasury Cash-Futures Basis Trade：流动性收紧或回购利率飙升时会放大去杠杆波动，是美国国债市场监管关注焦点。',
      refPageId: 'doc-basis-trade',
      sources: [
        { label: '国债基差交易详解', pageId: 'doc-basis-trade' },
      ],
    },
  };

  const PAGES = {
    'article-root': {
      id: 'article-root',
      url: 'https://notes.local/chrome-140-ai-extension-pipeline',
      title: '从 Chrome 140+ 渲染管线看新一代端侧 AI 浏览器插件',
      meta: '架构笔记 · 阅读约 5 分钟 · 起始页面',
      lead: '本原型运行在你的真实 Chrome 中：正文里的点状下划线由原生 CSS Custom Highlight API 绘制，不改动任何正文 DOM。点任意术语查释义并触发组内搜索，右侧思维链会实时记录意图与上下文。',
      takeawayHint: 'Chrome 140+ 的原生绘制层高亮、端侧 AI 与 sidePanel 事件让零侵入思维链插件终于能稳定落地。',
      sections: [
        {
          heading: '一、为什么以前做“页内点查”总是很脆弱',
          paragraphs: [
            '早期浏览器插件给网页标术语，做法几乎都是往正文中塞进大量 <code>&lt;span&gt;</code> 标签。一旦遇到现代前端框架渲染的文档站，DOM 水合状态很容易报错甚至闪退。直到 <code>CSS Custom Highlight API</code> 成熟，扩展才得以在绘制层直接描绘下划线而不动宿主节点。',
            '更关键的拐点发生在 Chrome 140：浏览器原生补齐了 highlightsFromPoint 方法。点击正文时，脚本不用再遍历几百个矩形坐标，直接按点击点就能命中对应术语，再把悬浮释义卡放进 Closed Shadow DOM 完成样式隔离。',
          ],
        },
        {
          heading: '二、从“查完就散”到确定性自动成组',
          paragraphs: [
            'Wiseone 解决了原地查词，但真正麻烦的是后续发散——用户点开搜索，新标签越开越多，过十分钟就忘了刚才为什么跳到这里。用 chrome.search.query 配合先建标签页、再归组、最后加载搜索词的三步流程，可以把探索过程牢牢锁在同一个 Tab Group 里。',
            '如果你想细看普通超链接怎么延续同一条思维链，可以直接点击<a href="#doc-tabgroups-search" class="article-link" data-ref="doc-tabgroups-search">零竞态成组与 tabGroups 说明</a>，观察右侧面板自动记下锚文本与原文语境句。',
          ],
        },
        {
          heading: '三、端侧模型与后台休眠的工程权衡',
          paragraphs: [
            '要做到点开即解释、又不把整页正文上传云端，当前最优解是优先探测 Chrome 内置的 Gemini Nano 模型。长链条复盘则交给 Summarizer API 生成结构化要点，硬件不满足条件时再降级到 Wiki/MDN 摘要。',
            '但在 MV3 架构下，后台最容易踩的坑是 Service Worker 休眠。若没有把活跃标签映射和待配对意图同步放进 storage.session，用户在文章里静静读两分钟再点下一个链接，思维链就会当场断掉。也可参阅「<a href="#doc-sw-lifecycle" class="article-link" data-ref="doc-sw-lifecycle">MV3 休眠保活与热状态设计</a>」。',
          ],
        },
      ],
    },
    'doc-highlight-api': {
      id: 'doc-highlight-api',
      url: 'https://developer.mozilla.org/zh-CN/docs/Web/API/CSS_Custom_Highlight_API',
      title: 'CSS Custom Highlight API 与 highlightsFromPoint',
      meta: 'MDN 参考 · 权威文档',
      lead: '通过 CSS.highlights.set() 在绘制层渲染范围样式，彻底告别篡改宿主 DOM。',
      takeawayHint: 'highlightsFromPoint(x, y) 可在 Chrome 140+ 原生完成自定义高亮的点击命中与 Shadow DOM 兼容。',
      sections: [
        {
          heading: '核心工作原理',
          paragraphs: [
            '脚本仅需使用 <code>TreeWalker</code> 扫描可视区段落并创建静态 <code>Range</code>，将其交给 <code>new Highlight(...)</code> 即可。浏览器负责在重绘阶段绘制 <code>::highlight()</code> 伪元素样式，因此不会触碰 React/Vue 管理的子节点。',
            '当用户点击正文时，优先执行 <code>CSS.highlights.highlightsFromPoint(e.clientX, e.clientY)</code>；若浏览器不支持，才回退到 <code>Range.getClientRects()</code>。也可以继续阅读<a href="#doc-shadow-dom" class="article-link" data-ref="doc-shadow-dom">Closed Shadow DOM 隔离实践</a>。',
          ],
        },
      ],
    },
    'doc-builtin-ai': {
      id: 'doc-builtin-ai',
      url: 'https://developer.chrome.com/docs/ai/built-in',
      title: 'Chrome Built-in AI：Gemini Nano 与 Summarizer API',
      meta: 'Chrome Developers · 官方文档',
      lead: 'Chrome 138+ 在桌面稳定版开放 Summarizer API，Extensions 中可调用 LanguageModel 进行端侧推理。',
      takeawayHint: 'availability() 返回 downloadable 时必须在可见扩展页面的用户点击手势内触发首次下载。',
      sections: [
        {
          heading: '可用性探测与硬件门禁',
          paragraphs: [
            '调用端侧模型前应先读取 <code>LanguageModel.availability()</code>。返回值分为 available、downloadable、downloading、unavailable 四档。桌面端需要至少 22 GB 可用磁盘与 4 GB 显存，因此产品层必须设计 Wiki/MDN 与 BYOK 的降级路径。',
            '当状态为 downloadable 时，Service Worker 休眠期或无手势上下文的后台调用会触发 NotAllowedError；最稳妥的交互是在 Side Panel 顶部放一条轻提示，由用户点击后再调用 create() 并监听 downloadprogress。',
          ],
        },
      ],
    },
    'doc-sw-lifecycle': {
      id: 'doc-sw-lifecycle',
      url: 'https://developer.chrome.com/docs/extensions/develop/concepts/service-workers',
      title: 'MV3 Service Worker 休眠与无状态保活',
      meta: 'Chrome Developers · 架构规范',
      lead: 'Extension Service Worker 约空闲 30 秒后终止，任何运行态映射都必须外置到 storage.session。',
      takeawayHint: '热映射存 storage.session（10 MB），持久思维链图谱存 IndexedDB（Dexie.js），两者分离。',
      sections: [
        {
          heading: '避免思维链断链的三条纪律',
          paragraphs: [
            '第一，所有 <code>tabId → nodeId</code>、<code>groupId → trailId</code> 和 4 秒有效期的 pendingIntents 必须写进 storage.session。第二，点击 Content Script 触发 <code>chrome.sidePanel.open()</code> 时，监听回调内禁止出现任何 <code>await</code>，否则 user gesture 立刻失效。',
            '想核对会话级内存配额与访问级别控制，请继续查看<a href="#doc-storage" class="article-link" data-ref="doc-storage">storage.session 分层方案</a>。',
          ],
        },
      ],
    },
    'doc-tabgroups-search': {
      id: 'doc-tabgroups-search',
      url: 'https://developer.chrome.com/docs/extensions/reference/api/tabGroups',
      title: 'chrome.tabGroups 与零竞态搜索成组流',
      meta: 'Chrome Developers · API 参考',
      lead: '先 tabs.create 拿到确定 tabId，再 tabs.group 建组或入组，最后调用 chrome.search.query({ text, tabId })。',
      takeawayHint: 'tabGroups 的运行 ID 会随会话销毁或共享组同步变化，绝不能拿 groupId 作为思维链主键。',
      sections: [
        {
          heading: '为什么不监听 onCreated 猜来源',
          paragraphs: [
            '如果先调用 <code>search.query({ disposition: "NEW_TAB" })</code> 再靠 <code>tabs.onCreated</code> 猜测新标签是否属于当前探索，一旦用户同时开了别的页面就会串组。改成确定性三步调用后，新页在加载搜索引擎结果前就已经躺在正确的 Tab Group 里了。',
            '同时要区分导航来源：监听 <code>webNavigation.onCommitted</code> 时只对 link、form_submit 或显式 intent 归因；用户在地址栏手输 URL（transitionType = typed）应自然脱离分组。',
          ],
        },
      ],
    },
    'doc-shadow-dom': {
      id: 'doc-shadow-dom',
      url: 'https://developer.mozilla.org/zh-CN/docs/Web/API/Web_components/Using_shadow_DOM',
      title: 'Closed Shadow DOM 悬浮卡片隔离实践',
      meta: 'MDN 参考 · 前端工程',
      lead: '扩展注入任意第三方网页时，用 Closed Shadow DOM 阻断双向样式污染。',
      takeawayHint: '固定宽 312px 的悬浮卡放在 Closed Shadow DOM 内，可兼顾视觉稳态与防宿主 CSS 污染。',
      sections: [
        {
          heading: '避开常见样式陷阱',
          paragraphs: [
            '宿主站点常见全局 reset（例如强行改写 button、p 行高或 box-sizing），会直接弄崩扩展卡片。在 <code>attachShadow({ mode: "closed" })</code> 根节点下重新声明基准变量与字体栈，并用 <code>all: initial</code> 做宿主隔离，就能在任意网站保持一致的暖纸阅读质感。',
          ],
        },
      ],
    },
    'doc-storage': {
      id: 'doc-storage',
      url: 'https://developer.chrome.com/docs/extensions/reference/api/storage',
      title: 'IndexedDB 与 storage.session 双层存储',
      meta: 'Chrome Developers · 存储规范',
      lead: '热映射与历史图谱分离，既保证 Service Worker 重启不丢链，又能承载数万条浏览节点。',
      takeawayHint: 'storage.session 容量约 10 MB 仅限单会话；持久图谱必须用 IndexedDB 按 trailId 与 normalizedUrl 建索引。',
      sections: [
        {
          heading: '数据生命周期划分',
          paragraphs: [
            'storage.session（Chrome 112+ 为 10 MB）读写接近内存速度且不写盘，适合承载当前会话的活跃标签表。历史思维链图谱、术语缓存与用户摘录则统一落盘到 IndexedDB，即便重启浏览器或关闭整组标签页，仍可在侧栏里随时恢复整条上下文。',
          ],
        },
      ],
    },
    'noise-ad': {
      id: 'noise-ad',
      url: 'https://promo.example/quick-landing-offer',
      title: '某聚合广告着陆页（短停留噪音示例）',
      meta: '外部推广页 · 非权威来源',
      lead: '如果你在 3 秒内切回其他标签页，侧栏开启「隐藏短停留页」后会自动把这类误点路过页折叠掉。',
      takeawayHint: '模拟低价值误点页：停留不足 3 秒且未派生子节点时将被自动降噪隐藏。',
      sections: [
        {
          heading: '为什么保留这个示例页',
          paragraphs: [
            '真实浏览时，用户从搜索引擎常会误点一篇标题党或聚合广告页，看一眼就关掉。如果不做 dwellMs（有效停留时长）过滤，思维链大纲很快会被垃圾节点淹没。你可以在 3 秒内点回刚才的标签页，看看侧栏过滤效果。',
          ],
        },
      ],
    },
    'independent-news': {
      id: 'independent-news',
      url: 'https://news.example/today',
      title: '每日科技简讯首页（主动脱离示例）',
      meta: '独立访问 · transitionType = typed',
      lead: '此页面模拟用户在地址栏手动输入网址打开无关站点，验证插件不会强行把它拉进正在调研的 Tab Group。',
      takeawayHint: 'typed / auto_bookmark 等主动导航视为脱离当前探索边界，保持顶栏未分组。',
      sections: [
        {
          heading: '清晰的成组边界同样重要',
          paragraphs: [
            '自动成组插件最容易让人烦躁的地方，是把之后所有无关浏览全塞进同一组里。本方案严格区分意图触发（点术语、组内超链接）与主动脱离（地址栏手输、点书签、新建空白页），确保每个 Tab Group 只服务一个主题。',
          ],
        },
      ],
    },
    'x-home': {
      id: 'x-home',
      url: 'https://x.com/home',
      title: 'X 信息流（Home）',
      isXFeed: true,
      adapter: 'x-twitter',
      tweets: [
        {
          statusId: '19820411203',
          author: 'Karpathy Notes',
          handle: '@karpathy_notes',
          time: '2 小时前',
          canonicalUrl: 'https://x.com/karpathy_notes/status/19820411203',
          detailPageId: 'x-tweet-19820411203',
          text: '复现长上下文推理时，真正卡脖子的往往不是算力而是 KV Cache 显存碎片。把 PagedAttention 接上 Speculative Decoding 后，并发吞吐翻了两倍多。',
          moreText: '进一步打开 FP8 量化 后，单卡并发还能再抬高一截，且端到端首字延迟几乎不变。',
          quote: {
            author: 'GPU Systems',
            handle: '@gpu_systems',
            text: '我们在 H100 上实测 32k 上下文请求：显存带宽利用率已达 84%，如果不做分页缓存，碎片率接近 55%。',
          },
          tcoLink: {
            displayUrl: 't.co/x9k2mPq',
            resolvedPageId: 'doc-paged-attention',
            resolvedLabel: 'arXiv:2309.06180（PagedAttention）',
          },
        },
        {
          statusId: '19820499871',
          author: 'Macro Desk',
          handle: '@macro_desk',
          time: '35 分钟前',
          canonicalUrl: 'https://x.com/macro_desk/status/19820499871',
          detailPageId: 'doc-basis-trade',
          text: '这周美债收益率曲线倒挂明显收窄，但对冲基金在回购端加杠杆做的基差交易规模仍接近历史高位，季末流动性值得盯紧。',
          moreText: '',
          quote: null,
          tcoLink: null,
        },
        {
          statusId: '19820551009',
          author: 'AI Systems',
          handle: '@ai_systems',
          time: '12 分钟前',
          canonicalUrl: 'https://x.com/ai_systems/article/20261201',
          detailPageId: 'x-article-1',
          text: '写了一篇 X Articles 长文，聊聊端侧 AI 插件如何接管信息流里的专业术语检索与溯源。',
          moreText: '',
          quote: null,
          articleCard: {
            kicker: 'X Articles',
            title: '端侧 AI 时代的信息检索流重构',
            desc: '零 DOM 侵入标注、捕获阶段拦截与跨页面思维链沉淀的实战拆解。',
            targetPageId: 'x-article-1',
          },
          tcoLink: null,
        },
      ],
    },
    'x-tweet-19820411203': {
      id: 'x-tweet-19820411203',
      url: 'https://x.com/karpathy_notes/status/19820411203',
      title: '@karpathy_notes：长上下文推理与 KV Cache',
      meta: 'X 推文详情 / Thread · statusId 19820411203',
      lead: '提示：你刚刚点击了推文卡片空白区，所以按 X 原生行为跳进了详情页。回到 x.com/home 直接点带点状下划线的术语，则会被捕获阶段拦截、原地弹卡不跳走。',
      takeawayHint: 'XAdapter 在捕获阶段拦截命中高亮术语的点击，其余区域完全放行保留原生交互。',
      sections: [
        {
          heading: '1/2 主推文与引用语境',
          paragraphs: [
            '复现长上下文推理时，真正卡脖子的往往不是算力而是 KV Cache 显存碎片。把 PagedAttention 接上 Speculative Decoding 后，并发吞吐翻了两倍多。进一步打开 FP8 量化 后，单卡并发还能再抬高一截。',
            '延伸阅读：<a href="#doc-paged-attention" class="article-link" data-ref="doc-paged-attention">PagedAttention 论文解读</a> 与 <a href="#doc-speculative" class="article-link" data-ref="doc-speculative">Speculative Decoding 原理</a>。',
          ],
        },
      ],
    },
    'x-article-1': {
      id: 'x-article-1',
      url: 'https://x.com/ai_systems/article/20261201',
      title: 'X Articles：端侧 AI 时代的信息检索流重构',
      meta: 'X Articles 长文 · @ai_systems',
      lead: 'X Articles 在 XAdapter 中走独立长文容器 [data-testid="twitterArticleReadView"]，阅读与高亮体验对齐 T1 博客长文。',
      takeawayHint: '把 X 信息流的碎片阅读与跨网站长文深挖统一在同一条思维链里，避免读完就忘。',
      sections: [
        {
          heading: '为什么社交信息流最需要思维链',
          paragraphs: [
            '普通长文里一个概念往往会铺陈两段解释，而 X 推文常常一句里塞进 KV Cache、PagedAttention 和 FP8 量化三个缩写。借助 <code>CSS Custom Highlight API</code> 零侵入标注与端侧 Gemini Nano 语境拼接，读者不用再一边刷推一边手动开十个搜索标签。',
          ],
        },
      ],
    },
    'doc-paged-attention': {
      id: 'doc-paged-attention',
      url: 'https://arxiv.org/abs/2309.06180',
      title: 'PagedAttention 论文解读（vLLM 核心机制）',
      meta: 'arXiv:2309.06180 · 经 t.co 合并后的真实落地页',
      lead: '将操作系统虚拟内存分页引入大模型推理 KV Cache 管理，大幅消除外部与内部显存碎片。',
      takeawayHint: 'PagedAttention 用分页块表映射逻辑 KV 位置，使几乎 96%+ 的显存用于有效 token。',
      sections: [
        {
          heading: '核心收益',
          paragraphs: [
            '传统连续显存预分配会让大量空间闲置在未生成的未来 token 上。PagedAttention 把 KV Cache 切成固定大小的块，支持按需分配与共享前缀（Copy-on-Write），高并发下吞吐提升显著。也可继续查阅 <a href="#doc-speculative" class="article-link" data-ref="doc-speculative">Speculative Decoding 原理</a>。',
          ],
        },
      ],
    },
    'doc-speculative': {
      id: 'doc-speculative',
      url: 'https://notes.local/speculative-decoding-guide',
      title: 'Speculative Decoding（投机解码）原理解析',
      meta: '技术文档 · 推理加速',
      lead: '通过小模型草稿与大模型并行校验，打破自回归逐 token 串行访存瓶颈。',
      takeawayHint: '投机解码通过拒绝采样保证与原大模型输出分布完全一致。',
      sections: [
        {
          heading: '为什么能变快',
          paragraphs: [
            '解码阶段受限于显存带宽而非算力，大模型一次验证 5 个草稿 token 的耗时与生成 1 个 token 接近。配合 FP8 量化 与 KV Cache 复用，可以显著降低端到端延迟。',
          ],
        },
      ],
    },
    'doc-basis-trade': {
      id: 'doc-basis-trade',
      url: 'https://notes.local/treasury-basis-trade',
      title: '国债期货基差交易与收益率曲线倒挂解析',
      meta: '宏观研报 · 独立主题示例',
      lead: '在 x.com/home 中从 @macro_desk 的推文触发时，该节点会自动归入独立的新思维链与不同颜色 Tab Group，不与前面的 AI 推理链混淆。',
      takeawayHint: '基差交易高度依赖回购市场融资成本，曲线倒挂收窄期需警惕去杠杆放大波动。',
      sections: [
        {
          heading: '策略本质与风险',
          paragraphs: [
            '基差交易通过做多现券、做空国债期货锁定到期收敛利差；由于单笔利差极窄，机构通常借助回购加杠杆。若融资成本骤升或收益率曲线倒挂剧烈波动，可能触发被动平仓。',
          ],
        },
      ],
    },
  };

  // 运行态模型：对照 technical-spec.md
  const GROUP_COLORS = ['blue', 'green', 'orange'];
  const state = {
    highlightEnabled: true,
    hoverPreview: false,
    sidePanelOpen: true,
    panelView: 'outline', // 'outline' | 'graph'
    foldSearch: true,
    hideBounce: true,
    activeTrailId: 'trail-1',
    activeTabId: 'tab-1',
    nextTabSeq: 2,
    nextNodeSeq: 2,
    nextEdgeSeq: 1,
    activeCardTerm: null,
    activeCardEngine: 'gemini_nano',
    activeCardContext: '',
    activeCardContextLabel: '原文语境',
    activeCardAnchorMeta: null, // { canonicalUrl, title, scopeId, sourcePageId }
    activeRanges: [], // { range, term, context, contextLabel, anchorMeta }
    expandedTweets: new Set(),
    focusStartedAt: Date.now(),
    tabHistory: ['tab-1'],
    groups: {}, // groupId -> { id, title, color, collapsed }
    tabs: [
      {
        id: 'tab-1',
        pageId: 'article-root',
        groupId: null,
        trailId: 'trail-1',
        nodeId: 'node-1',
        isIndependent: false,
      },
    ],
    trails: [
      {
        id: 'trail-1',
        title: 'Chrome 140+ 插件架构',
        rootNodeId: 'node-1',
        activeGroupId: null,
        color: 'blue',
        nodes: [
          {
            id: 'node-1',
            pageId: 'article-root',
            url: PAGES['article-root'].url,
            title: PAGES['article-root'].title,
            tabId: 'tab-1',
            dwellMs: 4200,
            isSearchHub: false,
            searchQuery: '',
            lookups: [],
            keyTakeaways: [],
          },
        ],
        edges: [],
      },
      {
        id: 'trail-archive',
        title: '本地知识库同步调研（归档示例）',
        rootNodeId: 'arch-1',
        activeGroupId: null,
        color: 'green',
        nodes: [
          {
            id: 'arch-1',
            pageId: 'doc-storage',
            url: PAGES['doc-storage'].url,
            title: 'IndexedDB 与 storage.session 双层存储',
            tabId: null,
            dwellMs: 18500,
            isSearchHub: false,
            searchQuery: '',
            lookups: [
              {
                term: 'storage.session',
                explanation: '单会话内存存储，配额 10 MB，用来在 Service Worker 休眠期保存活跃标签映射。',
              },
            ],
            keyTakeaways: ['将历史图谱与会话热映射分层存放，可避免重启后整条思维链丢失。'],
          },
          {
            id: 'arch-2',
            pageId: 'doc-sw-lifecycle',
            url: PAGES['doc-sw-lifecycle'].url,
            title: 'MV3 Service Worker 休眠与无状态保活',
            tabId: null,
            dwellMs: 12400,
            isSearchHub: false,
            searchQuery: '',
            lookups: [],
            keyTakeaways: [],
          },
        ],
        edges: [
          {
            id: 'arch-e1',
            fromNodeId: 'arch-1',
            toNodeId: 'arch-2',
            trigger: 'term_search',
            term: 'Service Worker 休眠',
            contextSnippet: '读写接近内存速度，专门用来扛过 Service Worker 的 30 秒自动休眠。',
          },
        ],
      },
    ],
  };

  // DOM 缓存
  const els = {
    tabStrip: document.getElementById('tabStrip'),
    newBlankTabBtn: document.getElementById('newBlankTabBtn'),
    navBackBtn: document.getElementById('navBackBtn'),
    navReloadBtn: document.getElementById('navReloadBtn'),
    omniboxForm: document.getElementById('omniboxForm'),
    omniboxInput: document.getElementById('omniboxInput'),
    toggleHighlightBtn: document.getElementById('toggleHighlightBtn'),
    togglePanelBtn: document.getElementById('togglePanelBtn'),
    guideBtn: document.getElementById('guideBtn'),
    guidePopover: document.getElementById('guidePopover'),
    guideCloseBtn: document.getElementById('guideCloseBtn'),
    highlightEngineStatus: document.getElementById('highlightEngineStatus'),
    activeGroupStatus: document.getElementById('activeGroupStatus'),
    dwellStatus: document.getElementById('dwellStatus'),
    hoverPreviewToggle: document.getElementById('hoverPreviewToggle'),
    openXFeedBtn: document.getElementById('openXFeedBtn'),
    openIndependentBtn: document.getElementById('openIndependentBtn'),
    pageContent: document.getElementById('pageContent'),
    pageViewport: document.getElementById('pageViewport'),
    sidePanel: document.getElementById('sidePanel'),
    trailSelect: document.getElementById('trailSelect'),
    panelNodeCount: document.getElementById('panelNodeCount'),
    viewOutlineBtn: document.getElementById('viewOutlineBtn'),
    viewGraphBtn: document.getElementById('viewGraphBtn'),
    foldSearchToggle: document.getElementById('foldSearchToggle'),
    hideBounceToggle: document.getElementById('hideBounceToggle'),
    outlineView: document.getElementById('outlineView'),
    graphView: document.getElementById('graphView'),
    summarizeBtn: document.getElementById('summarizeBtn'),
    exportMdBtn: document.getElementById('exportMdBtn'),
    termCard: document.getElementById('termCard'),
    termCardTitle: document.getElementById('termCardTitle'),
    termCardSource: document.getElementById('termCardSource'),
    termCardDesc: document.getElementById('termCardDesc'),
    termCardContextLabel: document.getElementById('termCardContextLabel'),
    termCardContext: document.getElementById('termCardContext'),
    termCardSources: document.getElementById('termCardSources'),
    termCardSourcesList: document.getElementById('termCardSourcesList'),
    termCardCloseBtn: document.getElementById('termCardCloseBtn'),
    termSearchBtn: document.getElementById('termSearchBtn'),
    termDirectRefBtn: document.getElementById('termDirectRefBtn'),
    termSaveNoteBtn: document.getElementById('termSaveNoteBtn'),
    modalBackdrop: document.getElementById('modalBackdrop'),
    modalTitle: document.getElementById('modalTitle'),
    modalBody: document.getElementById('modalBody'),
    modalCopyBtn: document.getElementById('modalCopyBtn'),
    modalDoneBtn: document.getElementById('modalDoneBtn'),
    modalCloseBtn: document.getElementById('modalCloseBtn'),
    toast: document.getElementById('toast'),
  };

  let modalCopyPayload = '';
  let toastTimer = null;
  let hoverTimer = null;
  let lastHoverKey = '';
  let supportsCustomHighlight = typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';
  let supportsHighlightsFromPoint = supportsCustomHighlight && typeof CSS.highlights.highlightsFromPoint === 'function';

  function getSiteAdapter(page) {
    if (page?.isXFeed || page?.url?.startsWith('https://x.com/')) {
      return { id: 'x-twitter', label: 'XAdapter' };
    }
    return { id: 'generic', label: 'GenericAdapter' };
  }

  function pickNextColor() {
    const used = new Set(state.trails.filter((t) => t.activeGroupId).map((t) => t.color));
    return GROUP_COLORS.find((c) => !used.has(c)) || GROUP_COLORS[state.trails.length % GROUP_COLORS.length];
  }

  function resolveScopedTrail(sourceTab, anchorMeta) {
    // 若在 X 信息流（1 URL 多推文）触发，按推文 scopeId 分建或复用独立思维链，避免串链
    if (anchorMeta?.scopeId) {
      let existing = state.trails.find(
        (tr) => tr.anchorScopeId === anchorMeta.scopeId || tr.nodes.some((n) => n.anchorScopeId === anchorMeta.scopeId)
      );
      if (existing) return existing;

      const newTrailId = `trail-x-${anchorMeta.scopeId}`;
      const rootNodeId = `node-${state.nextNodeSeq++}`;
      const handleMatch = anchorMeta.title.match(/^(@[\w]+)/);
      const groupLabel = handleMatch ? handleMatch[1] : anchorMeta.title.slice(0, 14);
      const newTrail = {
        id: newTrailId,
        title: anchorMeta.title,
        groupLabel,
        rootNodeId,
        anchorScopeId: anchorMeta.scopeId,
        activeGroupId: null,
        color: pickNextColor(),
        nodes: [
          {
            id: rootNodeId,
            pageId: anchorMeta.detailPageId || sourceTab.pageId,
            url: anchorMeta.canonicalUrl,
            title: anchorMeta.title,
            anchorScopeId: anchorMeta.scopeId,
            tabId: null,
            dwellMs: 3600,
            isSearchHub: false,
            searchQuery: '',
            lookups: [],
            keyTakeaways: [],
          },
        ],
        edges: [],
      };
      state.trails.unshift(newTrail);
      ensureTrailGroup(newTrail, null);
      return newTrail;
    }
    return getTrail(sourceTab.trailId || state.activeTrailId);
  }

  function openXFeedTab() {
    flushDwellTime();
    hideTermCard();
    const existing = state.tabs.find((t) => t.pageId === 'x-home');
    if (existing) {
      activateTab(existing.id);
      return;
    }
    const newTab = {
      id: `tab-${state.nextTabSeq++}`,
      pageId: 'x-home',
      groupId: null,
      trailId: null,
      nodeId: null,
      isIndependent: true,
    };
    state.tabs.push(newTab);
    state.activeTabId = newTab.id;
    state.focusStartedAt = Date.now();
    showToast('已打开 X 信息流（XAdapter 已就绪）');
    renderAll();
  }

  function getActiveTab() {
    return state.tabs.find((t) => t.id === state.activeTabId) || state.tabs[0];
  }

  function getTrail(trailId = state.activeTrailId) {
    return state.trails.find((t) => t.id === trailId) || state.trails[0];
  }

  function getNode(trail, nodeId) {
    return trail?.nodes.find((n) => n.id === nodeId);
  }

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 2400);
  }

  function escapeHtml(str) {
    return String(str)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function formatDwell(ms) {
    if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}s`;
    const m = Math.floor(ms / 60000);
    const s = Math.round((ms % 60000) / 1000);
    return `${m}m${s}s`;
  }

  function flushDwellTime() {
    const tab = getActiveTab();
    if (!tab || !tab.trailId || !tab.nodeId) return;
    const trail = getTrail(tab.trailId);
    const node = getNode(trail, tab.nodeId);
    if (!node) return;
    const delta = Math.max(0, Date.now() - state.focusStartedAt);
    node.dwellMs += delta;
    state.focusStartedAt = Date.now();
  }

  function extractSentenceContext(fullText, matchIndex, matchLen) {
    const sep = /[。！？!?；;\n]/;
    let start = matchIndex;
    while (start > 0 && !sep.test(fullText[start - 1])) start--;
    let end = matchIndex + matchLen;
    while (end < fullText.length && !sep.test(fullText[end])) end++;
    if (end < fullText.length && sep.test(fullText[end])) end++;
    const raw = fullText.slice(start, end).trim();
    return raw.length > 180 ? `${raw.slice(0, 177)}…` : raw;
  }

  // 生成动态搜索引擎页
  function ensureSearchPage(query) {
    const key = `serp:${query}`;
    if (PAGES[key]) return PAGES[key];
    const termInfo = TERMS[query];
    const refId = termInfo?.refPageId || 'doc-highlight-api';
    const refPage = PAGES[refId];
    const secondaryId = refId === 'doc-sw-lifecycle' ? 'doc-storage' : 'doc-tabgroups-search';
    const secondaryPage = PAGES[secondaryId];

    PAGES[key] = {
      id: key,
      url: `https://www.google.com/search?q=${encodeURIComponent(query)}`,
      title: `搜索：${query}`,
      query,
      isSearchHub: true,
      results: [
        {
          pageId: refId,
          url: refPage.url,
          title: refPage.title,
          snippet: refPage.lead,
          isNoise: false,
        },
        {
          pageId: secondaryId,
          url: secondaryPage.url,
          title: secondaryPage.title,
          snippet: secondaryPage.lead,
          isNoise: false,
        },
        {
          pageId: 'noise-ad',
          url: PAGES['noise-ad'].url,
          title: `【推广示例】${query} 快速入门聚合页`,
          snippet: '点开后立刻切回其他标签，用来体验侧栏「隐藏短停留页」如何过滤 3 秒内的误点噪音。',
          isNoise: true,
        },
      ],
    };
    return PAGES[key];
  }

  // 渲染 Chrome Tab Strip 与 Tab Group
  function renderTabs() {
    const frag = document.createDocumentFragment();
    const renderedGroups = new Set();

    for (const tab of state.tabs) {
      if (tab.groupId && state.groups[tab.groupId]) {
        if (renderedGroups.has(tab.groupId)) continue;
        renderedGroups.add(tab.groupId);
        const group = state.groups[tab.groupId];
        const wrap = document.createElement('div');
        wrap.className = 'tab-group-wrap';
        wrap.dataset.color = group.color;

        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'group-chip';
        chip.dataset.color = group.color;
        chip.title = group.collapsed ? '点击展开该分组' : '点击折叠该分组';
        chip.innerHTML = `<span class="group-chip-dot"></span><span>${escapeHtml(group.title)}</span>`;
        chip.addEventListener('click', () => {
          group.collapsed = !group.collapsed;
          renderTabs();
        });
        wrap.appendChild(chip);

        const groupTabs = state.tabs.filter((t) => t.groupId === group.id);
        for (const gt of groupTabs) {
          if (group.collapsed && gt.id !== state.activeTabId) continue;
          wrap.appendChild(buildTabButton(gt));
        }
        frag.appendChild(wrap);
      } else {
        frag.appendChild(buildTabButton(tab));
      }
    }

    els.tabStrip.innerHTML = '';
    els.tabStrip.appendChild(frag);
  }

  function buildTabButton(tab) {
    const page = PAGES[tab.pageId];
    const btn = document.createElement('div');
    btn.className = 'browser-tab';
    if (tab.id === state.activeTabId) btn.classList.add('is-active');
    if (page?.isSearchHub) btn.classList.add('is-search');
    if (tab.isIndependent) btn.classList.add('is-independent');
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(tab.id === state.activeTabId));
    btn.tabIndex = 0;

    const titleText = page ? page.title : tab.pageId;
    btn.innerHTML = `
      <span class="browser-tab-dot" aria-hidden="true"></span>
      <span class="browser-tab-title" title="${escapeHtml(titleText)}">${escapeHtml(titleText)}</span>
      <button type="button" class="tab-close" aria-label="关闭标签 ${escapeHtml(titleText)}" title="关闭标签（思维链记录会保留）">×</button>
    `;

    btn.addEventListener('click', (e) => {
      if (e.target.closest('.tab-close')) {
        e.stopPropagation();
        closeTab(tab.id);
        return;
      }
      activateTab(tab.id);
    });

    btn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        activateTab(tab.id);
      }
    });

    return btn;
  }

  function activateTab(tabId, recordHistory = true) {
    if (tabId === state.activeTabId) return;
    const next = state.tabs.find((t) => t.id === tabId);
    if (!next) return;

    flushDwellTime();
    hideTermCard();
    state.activeTabId = tabId;
    state.focusStartedAt = Date.now();
    if (recordHistory) {
      state.tabHistory.push(tabId);
      if (state.tabHistory.length > 20) state.tabHistory.shift();
    }
    if (next.trailId) {
      state.activeTrailId = next.trailId;
    }
    renderAll();
  }

  function closeTab(tabId) {
    if (state.tabs.length <= 1) {
      showToast('至少保留一个打开的标签页');
      return;
    }
    const idx = state.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;
    const tab = state.tabs[idx];

    if (tabId === state.activeTabId) flushDwellTime();

    if (tab.trailId && tab.nodeId) {
      const trail = getTrail(tab.trailId);
      const node = getNode(trail, tab.nodeId);
      if (node) node.tabId = null;
    }

    state.tabs.splice(idx, 1);

    // 清理已空的 Tab Group 运行时绑定（保留思维链持久记录）
    if (tab.groupId && !state.tabs.some((t) => t.groupId === tab.groupId)) {
      const trail = getTrail(tab.trailId);
      if (trail && trail.activeGroupId === tab.groupId) {
        trail.activeGroupId = null;
      }
      delete state.groups[tab.groupId];
    }

    if (tabId === state.activeTabId) {
      const fallback = state.tabs[Math.max(0, idx - 1)];
      state.activeTabId = fallback.id;
      state.focusStartedAt = Date.now();
      if (fallback.trailId) state.activeTrailId = fallback.trailId;
    }

    hideTermCard();
    showToast('已关闭标签页，思维链记录仍保留在侧栏');
    renderAll();
  }

  function ensureTrailGroup(trail, sourceTab) {
    if (trail.activeGroupId && state.groups[trail.activeGroupId]) {
      return trail.activeGroupId;
    }
    const gid = `grp-${trail.id}`;
    state.groups[gid] = {
      id: gid,
      title: trail.groupLabel || trail.title.slice(0, 14),
      color: trail.color || 'blue',
      collapsed: false,
    };
    trail.activeGroupId = gid;
    if (sourceTab && !sourceTab.isIndependent) {
      sourceTab.groupId = gid;
    }
    return gid;
  }

  function openPageInTrail({ sourceTab, pageId, trigger, term, contextSnippet, searchQuery, anchorMeta }) {
    flushDwellTime();
    hideTermCard();

    const trail = resolveScopedTrail(sourceTab, anchorMeta);
    const sourceNode = anchorMeta?.scopeId
      ? getNode(trail, trail.rootNodeId)
      : getNode(trail, sourceTab.nodeId) || getNode(trail, trail.rootNodeId);
    const page = PAGES[pageId];
    if (!page) return;

    const groupId = ensureTrailGroup(trail, anchorMeta?.scopeId ? null : sourceTab);

    // DAG 汇聚：若规范化 URL 已存在则复用节点，只补边与恢复 tabId
    let targetNode = trail.nodes.find((n) => n.url === page.url);
    let existingTab = targetNode?.tabId ? state.tabs.find((t) => t.id === targetNode.tabId) : null;

    if (!targetNode) {
      targetNode = {
        id: `node-${state.nextNodeSeq++}`,
        pageId,
        url: page.url,
        title: page.title,
        tabId: null,
        dwellMs: 0,
        isSearchHub: Boolean(page.isSearchHub),
        searchQuery: searchQuery || page.query || '',
        lookups: [],
        keyTakeaways: [],
      };
      trail.nodes.push(targetNode);
    }

    if (sourceNode && sourceNode.id !== targetNode.id) {
      const dupEdge = trail.edges.some(
        (e) => e.fromNodeId === sourceNode.id && e.toNodeId === targetNode.id && e.trigger === trigger
      );
      if (!dupEdge) {
        trail.edges.push({
          id: `edge-${state.nextEdgeSeq++}`,
          fromNodeId: sourceNode.id,
          toNodeId: targetNode.id,
          trigger,
          term: term || '',
          contextSnippet: contextSnippet || '',
          searchQuery: searchQuery || '',
        });
      }
    }

    if (existingTab) {
      existingTab.groupId = groupId;
      state.activeTabId = existingTab.id;
      showToast('目标页已在组内打开，已关联汇聚边并跳转');
    } else {
      const newTab = {
        id: `tab-${state.nextTabSeq++}`,
        pageId,
        groupId,
        trailId: trail.id,
        nodeId: targetNode.id,
        isIndependent: false,
      };
      targetNode.tabId = newTab.id;
      const sourceIdx = state.tabs.findIndex((t) => t.id === sourceTab.id);
      state.tabs.splice(sourceIdx + 1, 0, newTab);
      state.activeTabId = newTab.id;
    }

    state.activeTrailId = trail.id;
    state.focusStartedAt = Date.now();
    state.tabHistory.push(state.activeTabId);
    renderAll();
  }

  function restoreOrJumpNode(trail, node) {
    flushDwellTime();
    hideTermCard();

    if (node.tabId) {
      const existing = state.tabs.find((t) => t.id === node.tabId);
      if (existing) {
        activateTab(existing.id);
        return;
      }
    }

    const groupId = ensureTrailGroup(trail, null);
    const newTab = {
      id: `tab-${state.nextTabSeq++}`,
      pageId: node.pageId,
      groupId,
      trailId: trail.id,
      nodeId: node.id,
      isIndependent: false,
    };
    node.tabId = newTab.id;
    state.tabs.push(newTab);
    state.activeTabId = newTab.id;
    state.activeTrailId = trail.id;
    state.focusStartedAt = Date.now();
    showToast('已恢复已关闭页面并重新绑定至对应 Tab Group');
    renderAll();
  }

  function openIndependentTab(customUrl) {
    flushDwellTime();
    hideTermCard();
    const url = customUrl || PAGES['independent-news'].url;
    let pageId = 'independent-news';
    if (customUrl && customUrl !== PAGES['independent-news'].url) {
      pageId = `typed:${customUrl}`;
      if (!PAGES[pageId]) {
        PAGES[pageId] = {
          id: pageId,
          url: /^https?:\/\//.test(customUrl) ? customUrl : `https://${customUrl}`,
          title: `独立访问：${customUrl.replace(/^https?:\/\//, '').slice(0, 28)}`,
          meta: '手动输入 · transitionType = typed',
          lead: '此页面通过地址栏手动输入打开（模拟 transitionType = typed），不会自动并入当前思维链 Tab Group。',
          takeawayHint: '主动导航与探索链解耦，避免无关网页污染分组。',
          sections: [
            {
              heading: '脱离边界说明',
              paragraphs: ['顶栏显示该标签未归入任何彩色分组，右侧思维链面板也不会新增误关联节点。'],
            },
          ],
        };
      }
    }

    const newTab = {
      id: `tab-${state.nextTabSeq++}`,
      pageId,
      groupId: null,
      trailId: null,
      nodeId: null,
      isIndependent: true,
    };
    state.tabs.push(newTab);
    state.activeTabId = newTab.id;
    state.focusStartedAt = Date.now();
    showToast('已按 typed 导航打开独立页，未拉入当前思维链组');
    renderAll();
  }

  // 渲染主页面内容
  function renderPage() {
    const tab = getActiveTab();
    const page = PAGES[tab.pageId];
    els.omniboxInput.value = page.url;

    const groupInfo = tab.groupId && state.groups[tab.groupId]
      ? `分组：${state.groups[tab.groupId].title}`
      : '当前页未分组';
    els.activeGroupStatus.textContent = groupInfo;

    const currentTrail = tab.trailId ? getTrail(tab.trailId) : null;
    const currentNode = currentTrail && tab.nodeId ? getNode(currentTrail, tab.nodeId) : null;
    els.dwellStatus.textContent = currentNode
      ? `本页停留 ${formatDwell(currentNode.dwellMs)}`
      : '独立页面（未入链）';

    els.navBackBtn.disabled = state.tabHistory.length <= 1;

    if (page.isXFeed) {
      const tweetsHtml = page.tweets
        .map((tw) => {
          const isExpanded = state.expandedTweets.has(tw.statusId);
          const quoteHtml = tw.quote
            ? `
              <div class="x-quote-card" data-quote-text="${escapeHtml(tw.quote.text)}">
                <div class="x-quote-head"><strong>${escapeHtml(tw.quote.author)}</strong> ${escapeHtml(tw.quote.handle)}</div>
                <p class="x-quote-text">${escapeHtml(tw.quote.text)}</p>
              </div>
            `
            : '';
          const moreBtnHtml = tw.moreText && !isExpanded
            ? `<button type="button" class="x-tweet-more-btn" data-expand-tweet="${escapeHtml(tw.statusId)}">显示更多</button>`
            : '';
          const expandedHtml = tw.moreText && isExpanded
            ? `<p class="x-tweet-text" data-testid="tweetText">${escapeHtml(tw.moreText)}</p>`
            : '';
          const tcoHtml = tw.tcoLink
            ? `<button type="button" class="x-tco-link" data-tco-target="${escapeHtml(tw.tcoLink.resolvedPageId)}" data-tco-label="${escapeHtml(tw.tcoLink.resolvedLabel)}" data-status-id="${escapeHtml(tw.statusId)}">${escapeHtml(tw.tcoLink.displayUrl)} → ${escapeHtml(tw.tcoLink.resolvedLabel)}</button>`
            : '';
          const articleHtml = tw.articleCard
            ? `
              <div class="x-article-card" data-article-target="${escapeHtml(tw.articleCard.targetPageId)}" role="button" tabindex="0">
                <div class="x-article-card-kicker">${escapeHtml(tw.articleCard.kicker)}</div>
                <p class="x-article-card-title">${escapeHtml(tw.articleCard.title)}</p>
                <p class="x-article-card-desc">${escapeHtml(tw.articleCard.desc)}</p>
              </div>
            `
            : '';

          return `
            <article class="x-tweet-card" data-testid="tweet" data-status-id="${escapeHtml(tw.statusId)}" data-canonical-url="${escapeHtml(tw.canonicalUrl)}" data-detail-page="${escapeHtml(tw.detailPageId)}" data-title="${escapeHtml(`${tw.handle}：${tw.text.slice(0, 18)}…`)}">
              <div class="x-tweet-head">
                <span class="x-tweet-author">${escapeHtml(tw.author)}</span>
                <span class="x-tweet-handle">${escapeHtml(tw.handle)}</span>
                <span class="x-tweet-time">· ${escapeHtml(tw.time)}</span>
              </div>
              <p class="x-tweet-text" data-testid="tweetText">${escapeHtml(tw.text)}</p>
              ${expandedHtml}
              ${moreBtnHtml}
              ${quoteHtml}
              ${articleHtml}
              ${tcoHtml}
              <div class="x-tweet-foot">
                <span>锚点：<code>/status/${escapeHtml(tw.statusId)}</code></span>
                <span>点空白模拟进详情 · 点术语拦截弹出</span>
              </div>
            </article>
          `;
        })
        .join('');

      els.pageContent.innerHTML = `
        <div class="x-feed-header">
          <div>
            <h1 class="x-feed-title">X 信息流（Home）实景模拟</h1>
            <p class="x-feed-sub">验证 XAdapter 的四件事：捕获阶段拦截防误跳、展开长推增量补标、Quote Tweet 语境拼接、同页双主题推文按 <code>/status/&lt;id&gt;</code> 自动分建两组思维链。</p>
          </div>
        </div>
        <div class="x-feed-list" id="articleBody">${tweetsHtml}</div>
      `;

      // 「显示更多」原地展开 -> 触发增量重新标注
      els.pageContent.querySelectorAll('[data-expand-tweet]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          state.expandedTweets.add(btn.dataset.expandTweet);
          renderPage();
          showToast('已展开长推并增量补标新术语');
        });
      });

      // 模拟 t.co 重定向合并 -> 思维链直接记真实落地页
      els.pageContent.querySelectorAll('[data-tco-target]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const card = btn.closest('article[data-testid="tweet"]');
          const anchorMeta = card ? buildTweetAnchorMeta(card) : null;
          openPageInTrail({
            sourceTab: tab,
            pageId: btn.dataset.tcoTarget,
            trigger: 'hyperlink',
            term: btn.dataset.tcoLabel,
            contextSnippet: 't.co 短链 302 重定向已合并为真实落地页',
            anchorMeta,
          });
          showToast('已合并 t.co 重定向，思维链直记最终落地页');
        });
      });

      // X Articles 卡片跳转
      els.pageContent.querySelectorAll('[data-article-target]').forEach((el) => {
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          const card = el.closest('article[data-testid="tweet"]');
          const anchorMeta = card ? buildTweetAnchorMeta(card) : null;
          openPageInTrail({
            sourceTab: tab,
            pageId: el.dataset.articleTarget,
            trigger: 'hyperlink',
            term: 'X Articles 长文',
            contextSnippet: '从信息流进入 X Articles 长文阅读视图',
            anchorMeta,
          });
        });
      });

      // 整卡空白点击 -> 模拟 X 原生跳转到推文详情页
      els.pageContent.querySelectorAll('article[data-testid="tweet"]').forEach((card) => {
        card.addEventListener('click', (e) => {
          if (e.target.closest('button, a, .x-article-card')) return;
          const detailId = card.dataset.detailPage;
          if (!detailId || !PAGES[detailId]) return;
          const anchorMeta = buildTweetAnchorMeta(card);
          openPageInTrail({
            sourceTab: tab,
            pageId: detailId,
            trigger: 'hyperlink',
            term: '进入推文详情',
            contextSnippet: '点击推文空白区触发 X 原生卡片跳转',
            anchorMeta,
          });
        });
      });

      applyTermHighlights();
      return;
    }

    if (page.isSearchHub) {
      const itemsHtml = page.results
        .map(
          (r) => `
          <div class="serp-item ${r.isNoise ? 'is-noise' : ''}">
            <div class="serp-url">${escapeHtml(r.url)}</div>
            <button type="button" class="serp-title-btn" data-serp-page="${escapeHtml(r.pageId)}">${escapeHtml(r.title)}</button>
            <p class="serp-snippet">${escapeHtml(r.snippet)}</p>
            ${r.isNoise ? '<div class="serp-hint">提示：点开后 3 秒内切回，可在侧栏测试「隐藏短停留页」。</div>' : ''}
          </div>
        `
        )
        .join('');

      els.pageContent.innerHTML = `
        <div class="serp-header">
          <div class="serp-query-box">默认搜索引擎 · ${escapeHtml(page.query)}</div>
          <p class="serp-sub">由 <code>chrome.search.query({ text, tabId })</code> 在已绑定分组的标签页中加载。</p>
        </div>
        <div class="serp-list">${itemsHtml}</div>
      `;

      els.pageContent.querySelectorAll('[data-serp-page]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const targetPageId = btn.dataset.serpPage;
          openPageInTrail({
            sourceTab: tab,
            pageId: targetPageId,
            trigger: 'hyperlink',
            term: btn.textContent.trim(),
            contextSnippet: `搜索结果点击：${page.query}`,
          });
        });
      });

      clearHighlights();
      els.highlightEngineStatus.textContent = supportsHighlightsFromPoint
        ? 'Highlight API 就绪（搜索中转页不标注）'
        : 'Range 命中回退就绪（搜索中转页不标注）';
      return;
    }

    const sectionsHtml = page.sections
      .map(
        (sec) => `
        <section>
          <h2>${escapeHtml(sec.heading)}</h2>
          ${sec.paragraphs.map((p) => `<p>${p}</p>`).join('')}
        </section>
      `
      )
      .join('');

    const notesHtml = currentNode && (currentNode.lookups.length || currentNode.keyTakeaways.length)
      ? `
        <div class="inline-notes-box">
          <p class="inline-notes-title">本页已记录的微注脚与收获</p>
          ${currentNode.lookups
            .map(
              (lk) => `<div class="inline-note-item"><strong>${escapeHtml(lk.term)}</strong>：${escapeHtml(lk.explanation)}</div>`
            )
            .join('')}
          ${currentNode.keyTakeaways
            .map((tk) => `<div class="inline-note-item node-takeaway">${escapeHtml(tk)}</div>`)
            .join('')}
        </div>
      `
      : '';

    const canTakeaway = Boolean(currentNode);
    els.pageContent.innerHTML = `
      <div class="article-meta">
        <span>${escapeHtml(page.meta)}</span>
      </div>
      <h1 class="article-title">${escapeHtml(page.title)}</h1>
      <p class="article-lead">${escapeHtml(page.lead)}</p>
      <div class="article-body" id="articleBody">${sectionsHtml}</div>
      ${notesHtml}
      ${
        canTakeaway
          ? `<div class="article-actions-bar">
              <button type="button" class="subtle-action-btn" id="addTakeawayBtn">收束本页核心收获到思维链</button>
            </div>`
          : ''
      }
    `;

    // 绑定正文普通超链接 -> 继承组并写入 hyperlink 边
    els.pageContent.querySelectorAll('.article-link').forEach((link) => {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        const refId = link.dataset.ref;
        if (!refId || !PAGES[refId]) return;
        const pText = link.closest('p')?.textContent || '';
        const anchorText = link.textContent.trim();
        const idx = pText.indexOf(anchorText);
        const contextSnippet = idx >= 0 ? extractSentenceContext(pText, idx, anchorText.length) : pText.slice(0, 140);
        openPageInTrail({
          sourceTab: tab,
          pageId: refId,
          trigger: 'hyperlink',
          term: anchorText,
          contextSnippet,
        });
      });
    });

    const takeawayBtn = document.getElementById('addTakeawayBtn');
    if (takeawayBtn && currentNode) {
      takeawayBtn.addEventListener('click', () => {
        const text = page.takeawayHint || page.lead;
        if (!currentNode.keyTakeaways.includes(text)) {
          currentNode.keyTakeaways.push(text);
          showToast('已写入当前思维链节点的收获摘录');
          renderPage();
          renderSidePanel();
        } else {
          showToast('该条收获已在思维链中');
        }
      });
    }

    applyTermHighlights();
  }

  // 使用原生 CSS Custom Highlight API 进行零 DOM 侵入标注
  function clearHighlights() {
    state.activeRanges = [];
    if (supportsCustomHighlight) {
      CSS.highlights.delete('term-trail-hl');
      CSS.highlights.delete('term-trail-hl-active');
    }
  }

  function buildTweetAnchorMeta(card) {
    return {
      scopeId: card.dataset.statusId,
      canonicalUrl: card.dataset.canonicalUrl,
      title: card.dataset.title,
      detailPageId: card.dataset.detailPage,
    };
  }

  function applyTermHighlights() {
    clearHighlights();
    const articleBody = document.getElementById('articleBody');
    if (!articleBody) return;

    const currentPage = PAGES[getActiveTab().pageId];
    const adapter = getSiteAdapter(currentPage);

    if (!state.highlightEnabled) {
      els.highlightEngineStatus.textContent = `${adapter.label} · 术语高亮已暂停（仍支持划词）`;
      return;
    }

    const foundTerms = new Set();
    const rangeEntries = [];
    const termNames = Object.keys(TERMS).sort((a, b) => b.length - a.length);

    const walker = document.createTreeWalker(articleBody, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        if (node.parentElement?.closest('a, button, .x-tweet-head, .x-tweet-foot, .x-article-card')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const textNodes = [];
    let current;
    while ((current = walker.nextNode())) textNodes.push(current);

    for (const term of termNames) {
      if (foundTerms.has(term)) continue;
      for (const node of textNodes) {
        const val = node.nodeValue;
        const idx = val.indexOf(term);
        if (idx === -1) continue;
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + term.length);
        const pText = node.parentElement?.closest('p')?.textContent || val;
        const pIdx = pText.indexOf(term);
        let context = pIdx >= 0 ? extractSentenceContext(pText, pIdx, term.length) : val.trim();
        let contextLabel = '原文语境';
        let anchorMeta = null;

        // XAdapter：推文卡片自动绑定 /status/<id> 锚点并拼接 Quote Tweet 引用语境
        const tweetCard = node.parentElement?.closest('article[data-testid="tweet"]');
        if (tweetCard) {
          anchorMeta = buildTweetAnchorMeta(tweetCard);
          const quoteEl = tweetCard.querySelector('.x-quote-card');
          if (quoteEl?.dataset.quoteText) {
            context = `${context} ｜ 引用推文：${quoteEl.dataset.quoteText}`;
            contextLabel = '原文语境（已拼接主推文 + 引用推文）';
          } else {
            contextLabel = '原文语境（X 推文）';
          }
        }

        rangeEntries.push({ range, term, context, contextLabel, anchorMeta });
        foundTerms.add(term);
        break;
      }
    }

    state.activeRanges = rangeEntries;

    if (supportsCustomHighlight) {
      const hl = new Highlight(...rangeEntries.map((item) => item.range));
      CSS.highlights.set('term-trail-hl', hl);
      els.highlightEngineStatus.textContent = supportsHighlightsFromPoint
        ? `${adapter.label} · Highlight API 原生命中 (${rangeEntries.length})`
        : `${adapter.label} · Highlight API 绘制 (${rangeEntries.length})`;
    } else {
      els.highlightEngineStatus.textContent = `${adapter.label} · Range 回退命中 (${rangeEntries.length})`;
    }
  }

  function hitTestHighlightedTerm(clientX, clientY) {
    if (!state.highlightEnabled || !state.activeRanges.length) return null;

    // 优先走 Chrome 140+ 原生 highlightsFromPoint
    if (supportsHighlightsFromPoint) {
      const hits = CSS.highlights.highlightsFromPoint(clientX, clientY) || [];
      for (const hit of hits) {
        const matchedRanges = hit.ranges || [];
        for (const r of matchedRanges) {
          const entry = state.activeRanges.find(
            (e) =>
              e.range.startContainer === r.startContainer &&
              e.range.startOffset === r.startOffset &&
              e.range.endOffset === r.endOffset
          );
          if (entry) return entry;
        }
      }
    }

    // 回退：比对 Range 渲染矩形
    for (const entry of state.activeRanges) {
      const rects = entry.range.getClientRects();
      for (const rect of rects) {
        if (
          clientX >= rect.left - 2 &&
          clientX <= rect.right + 2 &&
          clientY >= rect.top - 2 &&
          clientY <= rect.bottom + 2
        ) {
          return entry;
        }
      }
    }
    return null;
  }

  function showTermCard({ term, context, contextLabel, anchorMeta, anchorRect, activeRange }) {
    state.activeCardTerm = term;
    state.activeCardContext = context;
    state.activeCardContextLabel = contextLabel || '原文语境';
    state.activeCardAnchorMeta = anchorMeta || null;
    state.activeCardEngine = 'gemini_nano';

    if (supportsCustomHighlight) {
      CSS.highlights.delete('term-trail-hl-active');
      if (activeRange) {
        CSS.highlights.set('term-trail-hl-active', new Highlight(activeRange));
      }
    }

    updateTermCardContent();

    els.termCard.hidden = false;
    const cardW = 312;
    const cardH = els.termCard.offsetHeight || 320;
    const pad = 12;
    let left = anchorRect.left;
    if (left + cardW > window.innerWidth - pad) left = window.innerWidth - cardW - pad;
    if (left < pad) left = pad;

    let top = anchorRect.bottom + 8;
    if (top + cardH > window.innerHeight - pad) {
      top = Math.max(pad, anchorRect.top - cardH - 8);
    }

    els.termCard.style.left = `${Math.round(left)}px`;
    els.termCard.style.top = `${Math.round(top)}px`;
  }

  function updateTermCardContent() {
    const term = state.activeCardTerm;
    const info = TERMS[term];
    const engine = state.activeCardEngine;

    els.termCardTitle.textContent = term;
    els.termCardSource.textContent = engine === 'gemini_nano' ? '端侧 Gemini Nano · 语境化解释' : 'Wiki / MDN 摘要缓存';
    els.termCardContextLabel.textContent = state.activeCardContextLabel || '原文语境';
    els.termCardContext.textContent = state.activeCardContext || '当前段落语境';

    if (info) {
      els.termCardDesc.textContent = info[engine];
      els.termDirectRefBtn.disabled = false;
      els.termDirectRefBtn.textContent = '直达参考页';
    } else {
      els.termCardDesc.textContent =
        engine === 'gemini_nano'
          ? `围绕「${term}」的划词快速解释：可结合原文语境在当前组内发起搜索，或先记作本页注脚稍后复盘。`
          : `静态百科缓存未收录「${term}」，点击「组内搜索深挖」可调用默认搜索引擎继续查询。`;
      els.termDirectRefBtn.disabled = true;
      els.termDirectRefBtn.textContent = '无预设参考页';
    }

    // Wiseone 式权威信源快捷入口
    const sources = info?.sources || [];
    if (sources.length) {
      els.termCardSources.hidden = false;
      els.termCardSourcesList.innerHTML = sources
        .map(
          (src) =>
            `<button type="button" class="source-link-btn" data-source-page="${escapeHtml(src.pageId)}">${escapeHtml(src.label)}</button>`
        )
        .join('');
      els.termCardSourcesList.querySelectorAll('[data-source-page]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const tab = getActiveTab();
          openPageInTrail({
            sourceTab: tab,
            pageId: btn.dataset.sourcePage,
            trigger: 'term_ref',
            term: `${state.activeCardTerm}（${btn.textContent}）`,
            contextSnippet: state.activeCardContext,
            anchorMeta: state.activeCardAnchorMeta,
          });
        });
      });
    } else {
      els.termCardSources.hidden = true;
      els.termCardSourcesList.innerHTML = '';
    }

    els.termCard.querySelectorAll('.engine-btn').forEach((btn) => {
      const isAct = btn.dataset.engine === engine;
      btn.classList.toggle('is-active', isAct);
      btn.setAttribute('aria-selected', String(isAct));
    });
  }

  function hideTermCard() {
    els.termCard.hidden = true;
    state.activeCardTerm = null;
    state.activeCardAnchorMeta = null;
    if (supportsCustomHighlight) {
      CSS.highlights.delete('term-trail-hl-active');
    }
  }

  // 计算经降噪过滤后的展示树
  function buildDisplayChildren(trail, parentId) {
    const rawEdges = trail.edges.filter((e) => e.fromNodeId === parentId);
    const results = [];

    for (const edge of rawEdges) {
      const target = getNode(trail, edge.toNodeId);
      if (!target) continue;

      const childEdges = trail.edges.filter((e) => e.fromNodeId === target.id);
      const isLiveActive = state.activeTabId && target.tabId === state.activeTabId;

      // 隐藏短停留路过页
      if (state.hideBounce && !isLiveActive && target.dwellMs < 3000 && childEdges.length === 0 && target.id !== trail.rootNodeId) {
        continue;
      }

      // 折叠搜索中转页（已有子节点时合并到连线标签）
      if (state.foldSearch && target.isSearchHub && childEdges.length > 0) {
        for (const ce of childEdges) {
          const grandChild = getNode(trail, ce.toNodeId);
          if (!grandChild) continue;
          const gcEdges = trail.edges.filter((e) => e.fromNodeId === grandChild.id);
          const gcActive = state.activeTabId && grandChild.tabId === state.activeTabId;
          if (state.hideBounce && !gcActive && grandChild.dwellMs < 3000 && gcEdges.length === 0) {
            continue;
          }
          results.push({
            node: grandChild,
            verb: '搜',
            label: target.searchQuery || edge.term || '术语检索',
            contextSnippet: edge.contextSnippet || ce.contextSnippet || '',
            foldedSearch: true,
          });
        }
        continue;
      }

      results.push({
        node: target,
        verb: edge.trigger === 'term_search' ? '搜' : edge.trigger === 'term_ref' ? '引' : '链',
        label: edge.term || target.title,
        contextSnippet: edge.contextSnippet || '',
        foldedSearch: false,
      });
    }

    return results;
  }

  function countHiddenStats(trail) {
    let foldedSearchCount = 0;
    let bounceHiddenCount = 0;

    for (const n of trail.nodes) {
      if (n.id === trail.rootNodeId) continue;
      const outEdges = trail.edges.filter((e) => e.fromNodeId === n.id);
      const isLiveActive = state.activeTabId && n.tabId === state.activeTabId;
      if (state.foldSearch && n.isSearchHub && outEdges.length > 0) {
        foldedSearchCount++;
      } else if (state.hideBounce && !isLiveActive && n.dwellMs < 3000 && outEdges.length === 0) {
        bounceHiddenCount++;
      }
    }
    return { foldedSearchCount, bounceHiddenCount };
  }

  function renderSidePanel() {
    // 填充思维链选择器
    els.trailSelect.innerHTML = state.trails
      .map(
        (tr) =>
          `<option value="${escapeHtml(tr.id)}" ${tr.id === state.activeTrailId ? 'selected' : ''}>${escapeHtml(tr.title)}</option>`
      )
      .join('');

    const trail = getTrail();
    els.panelNodeCount.textContent = `${trail.nodes.length} 节点`;

    els.viewOutlineBtn.classList.toggle('is-active', state.panelView === 'outline');
    els.viewOutlineBtn.setAttribute('aria-selected', String(state.panelView === 'outline'));
    els.viewGraphBtn.classList.toggle('is-active', state.panelView === 'graph');
    els.viewGraphBtn.setAttribute('aria-selected', String(state.panelView === 'graph'));

    els.outlineView.hidden = state.panelView !== 'outline';
    els.graphView.hidden = state.panelView !== 'graph';

    if (state.panelView === 'outline') {
      renderOutlineView(trail);
    } else {
      renderGraphView(trail);
    }
  }

  function renderOutlineView(trail) {
    const visited = new Set();

    function renderBranch(node, edgeInfo) {
      const isLoop = visited.has(node.id);
      visited.add(node.id);

      const isCurrent = Boolean(node.tabId && node.tabId === state.activeTabId);
      const isClosed = !node.tabId;
      const children = isLoop ? [] : buildDisplayChildren(trail, node.id);

      const card = document.createElement('div');
      card.className = 'node-branch';

      if (edgeInfo) {
        const edgeEl = document.createElement('div');
        edgeEl.className = 'edge-label';
        edgeEl.title = edgeInfo.contextSnippet ? `原文语境：${edgeInfo.contextSnippet}` : edgeInfo.label;
        edgeEl.innerHTML = `<span class="edge-label-verb">${escapeHtml(edgeInfo.verb)}:</span><span class="edge-label-term">${escapeHtml(edgeInfo.label)}</span>`;
        card.appendChild(edgeEl);
      }

      const body = document.createElement('div');
      body.className = 'node-card';
      if (isCurrent) body.classList.add('is-current');
      if (isClosed) body.classList.add('is-closed');
      if (node.isSearchHub) body.classList.add('is-search-hub');

      const stateText = isCurrent ? '当前阅读' : isClosed ? '已关闭 · 点击恢复' : '组内打开';
      const metaParts = [stateText, `停留 ${formatDwell(node.dwellMs)}`];
      if (node.isSearchHub) metaParts.push('搜索中转');
      if (isLoop) metaParts.push('汇聚引用');

      let subHtml = '';
      if (node.lookups.length || node.keyTakeaways.length) {
        subHtml = `
          <div class="node-sub-list">
            ${node.lookups
              .map(
                (lk) => `<div class="node-sub-item">注脚 <strong>${escapeHtml(lk.term)}</strong></div>`
              )
              .join('')}
            ${node.keyTakeaways
              .map((tk) => `<div class="node-sub-item node-takeaway">${escapeHtml(tk.slice(0, 42))}${tk.length > 42 ? '…' : ''}</div>`)
              .join('')}
          </div>
        `;
      }

      body.innerHTML = `
        <div class="node-title-row">
          <p class="node-title">${escapeHtml(node.title)}</p>
        </div>
        <div class="node-meta">${metaParts.map((m) => `<span>${escapeHtml(m)}</span>`).join('')}</div>
        ${subHtml}
      `;
      body.addEventListener('click', () => restoreOrJumpNode(trail, node));
      card.appendChild(body);

      if (children.length) {
        const chWrap = document.createElement('div');
        chWrap.className = 'node-children';
        for (const ch of children) {
          chWrap.appendChild(renderBranch(ch.node, ch));
        }
        card.appendChild(chWrap);
      }

      return card;
    }

    const root = getNode(trail, trail.rootNodeId);
    els.outlineView.innerHTML = '';
    if (root) els.outlineView.appendChild(renderBranch(root, null));

    const { foldedSearchCount, bounceHiddenCount } = countHiddenStats(trail);
    if (foldedSearchCount > 0 || bounceHiddenCount > 0) {
      const parts = [];
      if (foldedSearchCount > 0) parts.push(`已折叠 ${foldedSearchCount} 个搜索中转页`);
      if (bounceHiddenCount > 0) parts.push(`已隐藏 ${bounceHiddenCount} 个短停留路过页`);
      const tip = document.createElement('div');
      tip.className = 'hidden-summary';
      tip.textContent = parts.join('，');
      els.outlineView.appendChild(tip);
    }
  }

  function renderGraphView(trail) {
    // 简单分层 SVG 布局（适配窄侧栏 332px 宽）
    const levels = new Map();
    const queue = [{ id: trail.rootNodeId, depth: 0 }];
    levels.set(trail.rootNodeId, 0);

    while (queue.length) {
      const { id, depth } = queue.shift();
      for (const e of trail.edges.filter((ed) => ed.fromNodeId === id)) {
        if (!levels.has(e.toNodeId)) {
          levels.set(e.toNodeId, depth + 1);
          queue.push({ id: e.toNodeId, depth: depth + 1 });
        }
      }
    }

    for (const n of trail.nodes) {
      if (!levels.has(n.id)) levels.set(n.id, 0);
    }

    const rows = [];
    for (const n of trail.nodes) {
      const d = levels.get(n.id) || 0;
      if (!rows[d]) rows[d] = [];
      rows[d].push(n);
    }

    const svgW = 328;
    const nodeH = 44;
    const rowGap = 76;
    const padTop = 18;
    const pos = new Map();

    rows.forEach((row, rIdx) => {
      const count = row.length;
      const nodeW = count === 1 ? 260 : count === 2 ? 148 : 100;
      const totalW = count * nodeW + (count - 1) * 12;
      const startX = (svgW - totalW) / 2;
      row.forEach((n, i) => {
        pos.set(n.id, {
          x: startX + i * (nodeW + 12),
          y: padTop + rIdx * rowGap,
          w: nodeW,
          h: nodeH,
          node: n,
        });
      });
    });

    const svgH = Math.max(220, padTop * 2 + rows.length * rowGap - (rowGap - nodeH));
    const edgesSvg = trail.edges
      .map((e) => {
        const a = pos.get(e.fromNodeId);
        const b = pos.get(e.toNodeId);
        if (!a || !b) return '';
        const x1 = a.x + a.w / 2;
        const y1 = a.y + a.h;
        const x2 = b.x + b.w / 2;
        const y2 = b.y;
        const midY = (y1 + y2) / 2;
        return `<path d="M${x1},${y1} C${x1},${midY} ${x2},${midY} ${x2},${y2}" fill="none" stroke="rgba(36,82,122,0.52)" stroke-width="1.5" marker-end="url(#tt-arrow)"/>`;
      })
      .join('');

    const nodesSvg = Array.from(pos.values())
      .map((p) => {
        const isCurrent = Boolean(p.node.tabId && p.node.tabId === state.activeTabId);
        const isClosed = !p.node.tabId;
        const fill = isCurrent ? '#e5eef6' : isClosed ? '#ece9e0' : '#ffffff';
        const stroke = isCurrent ? '#24527a' : isClosed ? '#7c848d' : 'rgba(36,82,122,0.45)';
        const dash = p.node.isSearchHub ? 'stroke-dasharray="4 3"' : '';
        const maxChars = p.w > 200 ? 18 : p.w > 120 ? 10 : 6;
        const label = p.node.title.length > maxChars ? `${p.node.title.slice(0, maxChars)}…` : p.node.title;
        return `
          <g class="graph-node" data-node-id="${escapeHtml(p.node.id)}" style="cursor:pointer;">
            <rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="7" fill="${fill}" stroke="${stroke}" stroke-width="${isCurrent ? '2' : '1.25'}" ${dash}/>
            <text x="${p.x + p.w / 2}" y="${p.y + 26}" text-anchor="middle" font-size="12" font-weight="${isCurrent ? '600' : '500'}" fill="#18222f">${escapeHtml(label)}</text>
          </g>
        `;
      })
      .join('');

    els.graphView.innerHTML = `
      <svg class="graph-svg" viewBox="0 0 ${svgW} ${svgH}" role="img" aria-label="思维链拓扑关系图">
        <defs>
          <marker id="tt-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0,1 L7,4 L0,7 z" fill="rgba(36,82,122,0.65)"/>
          </marker>
        </defs>
        ${edgesSvg}
        ${nodesSvg}
      </svg>
      <div class="graph-legend">
        <span class="legend-item"><span class="legend-swatch"></span>普通页</span>
        <span class="legend-item"><span class="legend-swatch is-search"></span>搜索中转</span>
        <span class="legend-item"><span class="legend-swatch is-closed"></span>已关闭</span>
      </div>
    `;

    els.graphView.querySelectorAll('.graph-node').forEach((g) => {
      g.addEventListener('click', () => {
        const node = getNode(trail, g.dataset.nodeId);
        if (node) restoreOrJumpNode(trail, node);
      });
    });
  }

  function renderAll() {
    renderTabs();
    renderPage();
    renderSidePanel();
    els.sidePanel.classList.toggle('is-hidden', !state.sidePanelOpen);
    els.togglePanelBtn.classList.toggle('is-active', state.sidePanelOpen);
    els.togglePanelBtn.setAttribute('aria-pressed', String(state.sidePanelOpen));
    els.toggleHighlightBtn.classList.toggle('is-active', state.highlightEnabled);
    els.toggleHighlightBtn.setAttribute('aria-pressed', String(state.highlightEnabled));
  }

  function generateMarkdown(trail) {
    const lines = [
      `# 思维链：${trail.title}`,
      '',
      `- 节点数：${trail.nodes.length}`,
      `- 连线数：${trail.edges.length}`,
      '',
      '## 探索节点与摘录',
      '',
    ];

    for (const n of trail.nodes) {
      const status = n.tabId ? '打开中' : '已关闭';
      lines.push(`### ${n.title}`);
      lines.push(`- URL：${n.url}`);
      lines.push(`- 状态：${status} · 停留 ${formatDwell(n.dwellMs)}`);
      for (const lk of n.lookups) {
        lines.push(`- 注脚 **${lk.term}**：${lk.explanation}`);
      }
      for (const tk of n.keyTakeaways) {
        lines.push(`- 收获：${tk}`);
      }
      lines.push('');
    }

    lines.push('## Mermaid 关系图', '', '```mermaid', 'flowchart TD');
    for (const n of trail.nodes) {
      const safe = n.title.replaceAll('"', "'").slice(0, 22);
      lines.push(`  ${n.id.replaceAll('-', '_')}["${safe}"]`);
    }
    for (const e of trail.edges) {
      const label = (e.term || e.trigger).replaceAll('"', "'").slice(0, 14);
      lines.push(`  ${e.fromNodeId.replaceAll('-', '_')} -- "${label}" --> ${e.toNodeId.replaceAll('-', '_')}`);
    }
    lines.push('```');
    return lines.join('\n');
  }

  function openModal({ title, html, copyText }) {
    els.modalTitle.textContent = title;
    els.modalBody.innerHTML = html;
    modalCopyPayload = copyText || '';
    els.modalCopyBtn.hidden = !modalCopyPayload;
    els.modalBackdrop.hidden = false;
  }

  function closeModal() {
    els.modalBackdrop.hidden = true;
  }

  // 事件绑定
  els.newBlankTabBtn.addEventListener('click', () => openIndependentTab('https://news.example/today'));
  els.openIndependentBtn.addEventListener('click', () => openIndependentTab('https://news.example/today'));
  els.openXFeedBtn.addEventListener('click', openXFeedTab);

  els.hoverPreviewToggle.addEventListener('change', () => {
    state.hoverPreview = els.hoverPreviewToggle.checked;
    if (!state.hoverPreview && hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    showToast(state.hoverPreview ? '已开启悬停 450ms 延迟预览' : '已恢复默认轻点触发（防滚动误触）');
  });

  els.navBackBtn.addEventListener('click', () => {
    if (state.tabHistory.length <= 1) return;
    state.tabHistory.pop();
    const prevId = state.tabHistory[state.tabHistory.length - 1];
    if (state.tabs.some((t) => t.id === prevId)) {
      activateTab(prevId, false);
    }
  });

  els.navReloadBtn.addEventListener('click', () => {
    applyTermHighlights();
    showToast('已重新扫描当前视口术语');
  });

  els.omniboxForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = els.omniboxInput.value.trim();
    if (!val) return;
    if (/^https?:\/\/(x|twitter)\.com(\/home)?\/?$/i.test(val) || /^(x|twitter)\.com(\/home)?\/?$/i.test(val)) {
      openXFeedTab();
      return;
    }
    openIndependentTab(val);
  });

  els.toggleHighlightBtn.addEventListener('click', () => {
    state.highlightEnabled = !state.highlightEnabled;
    hideTermCard();
    renderAll();
  });

  els.togglePanelBtn.addEventListener('click', () => {
    state.sidePanelOpen = !state.sidePanelOpen;
    renderAll();
  });

  els.guideBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = els.guidePopover.hidden;
    els.guidePopover.hidden = !willOpen;
    els.guideBtn.setAttribute('aria-expanded', String(willOpen));
  });

  els.guideCloseBtn.addEventListener('click', () => {
    els.guidePopover.hidden = true;
    els.guideBtn.setAttribute('aria-expanded', 'false');
  });

  els.trailSelect.addEventListener('change', () => {
    state.activeTrailId = els.trailSelect.value;
    renderSidePanel();
  });

  els.viewOutlineBtn.addEventListener('click', () => {
    state.panelView = 'outline';
    renderSidePanel();
  });

  els.viewGraphBtn.addEventListener('click', () => {
    state.panelView = 'graph';
    renderSidePanel();
  });

  els.foldSearchToggle.addEventListener('change', () => {
    state.foldSearch = els.foldSearchToggle.checked;
    renderSidePanel();
  });

  els.hideBounceToggle.addEventListener('change', () => {
    state.hideBounce = els.hideBounceToggle.checked;
    renderSidePanel();
  });

  // 捕获阶段拦截：在 X 信息流等整卡可点击站点上，命中高亮术语时阻断整卡跳转详情页
  els.pageContent.addEventListener(
    'click',
    (e) => {
      if (e.target.closest('a, button, input, .term-card, .x-article-card')) return;
      const sel = window.getSelection()?.toString().trim() || '';
      if (sel.length >= 2) return;

      const hit = hitTestHighlightedTerm(e.clientX, e.clientY);
      if (!hit) {
        hideTermCard();
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      const rect = hit.range.getBoundingClientRect();
      showTermCard({
        term: hit.term,
        context: hit.context,
        contextLabel: hit.contextLabel,
        anchorMeta: hit.anchorMeta,
        anchorRect: rect,
        activeRange: hit.range,
      });
    },
    true
  );

  // 可选：悬停 450ms 延迟预览（默认关闭，模拟 Wiseone 悬停体验与防误触权衡）
  els.pageContent.addEventListener('pointermove', (e) => {
    if (!state.hoverPreview) return;
    const hit = hitTestHighlightedTerm(e.clientX, e.clientY);
    if (!hit) {
      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
      lastHoverKey = '';
      return;
    }
    const key = `${hit.term}@${hit.anchorMeta?.scopeId || 'page'}`;
    if (key === lastHoverKey) return;
    lastHoverKey = key;
    if (hoverTimer) clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      if (!state.hoverPreview) return;
      showTermCard({
        term: hit.term,
        context: hit.context,
        contextLabel: hit.contextLabel,
        anchorMeta: hit.anchorMeta,
        anchorRect: hit.range.getBoundingClientRect(),
        activeRange: hit.range,
      });
    }, 450);
  });

  els.pageContent.addEventListener('mouseup', () => {
    const sel = window.getSelection();
    const text = sel?.toString().trim() || '';
    if (text.length < 2 || text.length > 26 || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!range.intersectsNode(els.pageContent)) return;
    const anchorEl = range.startContainer.parentElement?.closest('p');
    const fullText = anchorEl?.textContent || text;
    const idx = fullText.indexOf(text);
    let context = idx >= 0 ? extractSentenceContext(fullText, idx, text.length) : fullText.slice(0, 140);
    let contextLabel = '原文语境';
    let anchorMeta = null;
    const tweetCard = range.startContainer.parentElement?.closest('article[data-testid="tweet"]');
    if (tweetCard) {
      anchorMeta = buildTweetAnchorMeta(tweetCard);
      const quoteEl = tweetCard.querySelector('.x-quote-card');
      if (quoteEl?.dataset.quoteText) {
        context = `${context} ｜ 引用推文：${quoteEl.dataset.quoteText}`;
        contextLabel = '原文语境（已拼接主推文 + 引用推文）';
      } else {
        contextLabel = '原文语境（X 推文）';
      }
    }
    showTermCard({
      term: text,
      context,
      contextLabel,
      anchorMeta,
      anchorRect: range.getBoundingClientRect(),
      activeRange: null,
    });
  });

  els.termCard.querySelectorAll('.engine-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeCardEngine = btn.dataset.engine;
      updateTermCardContent();
    });
  });

  els.termCardCloseBtn.addEventListener('click', hideTermCard);

  els.termSearchBtn.addEventListener('click', () => {
    const tab = getActiveTab();
    if (!state.activeCardTerm) return;
    const anchorMeta = state.activeCardAnchorMeta;
    if (tab.isIndependent && !anchorMeta?.scopeId) {
      // 从独立页主动查词发起新探索时，新建一条思维链
      const newTrailId = `trail-${Date.now()}`;
      const rootNodeId = `node-${state.nextNodeSeq++}`;
      const page = PAGES[tab.pageId];
      const newTrail = {
        id: newTrailId,
        title: state.activeCardTerm.slice(0, 14),
        rootNodeId,
        activeGroupId: null,
        color: pickNextColor(),
        nodes: [
          {
            id: rootNodeId,
            pageId: tab.pageId,
            url: page.url,
            title: page.title,
            tabId: tab.id,
            dwellMs: 2500,
            isSearchHub: false,
            searchQuery: '',
            lookups: [],
            keyTakeaways: [],
          },
        ],
        edges: [],
      };
      state.trails.unshift(newTrail);
      tab.trailId = newTrailId;
      tab.nodeId = rootNodeId;
      tab.isIndependent = false;
      state.activeTrailId = newTrailId;
    }

    const query = state.activeCardTerm;
    const serp = ensureSearchPage(query);
    openPageInTrail({
      sourceTab: tab,
      pageId: serp.id,
      trigger: 'term_search',
      term: query,
      searchQuery: query,
      contextSnippet: state.activeCardContext,
      anchorMeta,
    });
    showToast(
      anchorMeta?.scopeId
        ? `已按 /status/${anchorMeta.scopeId} 锚定思维链并搜索「${query}」`
        : `已在分组中搜索「${query}」并记录思维链边`
    );
  });

  els.termDirectRefBtn.addEventListener('click', () => {
    const tab = getActiveTab();
    const info = TERMS[state.activeCardTerm];
    if (!info?.refPageId) return;
    if (tab.isIndependent && !state.activeCardAnchorMeta?.scopeId) {
      showToast('独立页请先用「组内搜索深挖」创建新思维链');
      return;
    }
    openPageInTrail({
      sourceTab: tab,
      pageId: info.refPageId,
      trigger: 'term_ref',
      term: state.activeCardTerm,
      contextSnippet: state.activeCardContext,
      anchorMeta: state.activeCardAnchorMeta,
    });
  });

  els.termSaveNoteBtn.addEventListener('click', () => {
    const tab = getActiveTab();
    if (!tab.trailId || !tab.nodeId) {
      showToast('独立页面未归入思维链，暂不支持写注脚');
      return;
    }
    const trail = getTrail(tab.trailId);
    const node = getNode(trail, tab.nodeId);
    const term = state.activeCardTerm;
    const explanation = TERMS[term]?.[state.activeCardEngine] || `语境注脚：${state.activeCardContext}`;
    if (!node.lookups.some((l) => l.term === term)) {
      node.lookups.push({ term, explanation });
      showToast(`已将「${term}」记作本页微注脚`);
    } else {
      showToast(`「${term}」已在注脚中`);
    }
    hideTermCard();
    renderPage();
    renderSidePanel();
  });

  // 总结与导出
  els.summarizeBtn.addEventListener('click', () => {
    const trail = getTrail();
    const allLookups = trail.nodes.flatMap((n) => n.lookups);
    const allTakeaways = trail.nodes.flatMap((n) => n.keyTakeaways);
    const searchTerms = trail.edges.filter((e) => e.trigger === 'term_search').map((e) => e.term);
    const visitedPages = trail.nodes.filter((n) => !n.isSearchHub).map((n) => n.title);

    const html = `
      <div class="summary-block">
        <h3>探索主线（模拟 Chrome Summarizer API · key-points）</h3>
        <ul>
          <li>围绕主题「${escapeHtml(trail.title)}」，共访问 <strong>${trail.nodes.length}</strong> 个节点、产生 <strong>${trail.edges.length}</strong> 条因果跳转边。</li>
          <li>已阅核心页面：${visitedPages.map((t) => escapeHtml(t)).join(' → ') || '暂无'}。</li>
          ${searchTerms.length ? `<li>主动深挖术语：${searchTerms.map((t) => `<code>${escapeHtml(t)}</code>`).join('、')}。</li>` : '<li>尚未通过悬浮卡发起术语搜索，可点击正文高亮术语试一试。</li>'}
        </ul>
      </div>
      <div class="summary-block">
        <h3>沉淀注脚与收获</h3>
        <ul>
          ${allLookups.map((l) => `<li><strong>${escapeHtml(l.term)}</strong>：${escapeHtml(l.explanation)}</li>`).join('')}
          ${allTakeaways.map((tk) => `<li>收获：${escapeHtml(tk)}</li>`).join('')}
          ${!allLookups.length && !allTakeaways.length ? '<li>暂无原地注脚或收获摘录。</li>' : ''}
        </ul>
      </div>
    `;
    openModal({ title: 'AI 思维链总结（端侧模拟输出）', html, copyText: '' });
  });

  els.exportMdBtn.addEventListener('click', () => {
    const trail = getTrail();
    const md = generateMarkdown(trail);
    openModal({
      title: '导出 Markdown（含 Mermaid 图）',
      html: `<pre class="modal-pre">${escapeHtml(md)}</pre>`,
      copyText: md,
    });
  });

  els.modalCloseBtn.addEventListener('click', closeModal);
  els.modalDoneBtn.addEventListener('click', closeModal);
  els.modalBackdrop.addEventListener('click', (e) => {
    if (e.target === els.modalBackdrop) closeModal();
  });

  els.modalCopyBtn.addEventListener('click', async () => {
    if (!modalCopyPayload) return;
    try {
      await navigator.clipboard.writeText(modalCopyPayload);
      showToast('已复制到剪贴板');
    } catch {
      showToast('当前环境限制剪贴板写入，请手动全选复制');
    }
  });

  // 全局点击关闭浮卡 & Esc
  document.addEventListener('click', (e) => {
    if (!els.termCard.hidden && !els.termCard.contains(e.target) && !els.pageContent.contains(e.target)) {
      hideTermCard();
    }
    if (!els.guidePopover.hidden && !els.guidePopover.contains(e.target) && e.target !== els.guideBtn) {
      els.guidePopover.hidden = true;
      els.guideBtn.setAttribute('aria-expanded', 'false');
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      hideTermCard();
      els.guidePopover.hidden = true;
      els.guideBtn.setAttribute('aria-expanded', 'false');
      closeModal();
    }
  });

  // 每秒刷新顶部停留计时显示
  setInterval(() => {
    const tab = getActiveTab();
    if (!tab?.trailId || !tab?.nodeId) return;
    const trail = getTrail(tab.trailId);
    const node = getNode(trail, tab.nodeId);
    if (!node) return;
    const liveMs = node.dwellMs + Math.max(0, Date.now() - state.focusStartedAt);
    els.dwellStatus.textContent = `本页停留 ${formatDwell(liveMs)}`;
  }, 1000);

  renderAll();
})();
