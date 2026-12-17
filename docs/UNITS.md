# 交流单元与五级闯关（v0.5 计划，2026-12-16 定）

本文件取代 PRD 第 27 节里的第 1–3 步（卡片改版加回忆模式、串讲、AI 面试官）。第 0 步（测评）和第 4 步（每月测评）不变。前半部分是计划，后半部分是第一次交付的设计说明。

---

## 一、计划

### 1. 结论与目标

把训练单位从“一句话”改成“一个面试问题加上它的追问”，再用五级闯关，从跟读一步步过渡到被追问时也能自由回答。

最终目标：能用英语完成一场 45–60 分钟的机器学习工程师技术面试，跟面试官有来有回地交流，而不是只会背准备好的答案。

为什么要改：跟读练的是“看着能说出来”，面试要的是“没东西看也能说出来”。前一种练得再熟，也不会自动变成后一种。新的流程是先自己说，卡住了才一层层给提示，练的是后一种。

原则不变：Dicta 保持克制，只服务求职面试。这次只改学习流程，不扩展到其他场景。

### 2. 交流单元

交流单元是容器，五级闯关是单元里的进度。一个单元包含：

- 一个面试问题（有标准音）
- 一份参考回答，默认隐藏
- 关键表达（就是现有句子里要学的短语）
- 2–3 个可能的追问

### 3. 五个关卡

| 关 | 做什么 | 过关（默认值，第一次交付前确认） |
|---|---|---|
| 1 跟读 | 听标准音，跟读一句 | 沿用现在的 80 分 |
| 2 回忆 | 看着中文意思，用英文说出一小段（长句按短语切开） | AI 判断意思分 80 以上，换个说法也算；第一遍、没看答案 |
| 3 小段回答 | 用约 30 秒讲单元里的一小段，屏幕只给英文要点 | 说够 20 秒，三个要点至少说到两个 |
| 4 完整回答 | 用 1–2 分钟完整回答单元的问题，不给参考 | 说够 60 秒，答到问题的核心，技术上没有明显错误 |
| 5 被追问 | AI 根据刚才的回答追问 1–2 次，只放音频、不显示文字 | 答到了追问问的那个点 |

闯关规则：

- 打开应用直接进入下一个该练的单元和关卡，不让用户选。
- 单元里的句子都已经 ★★ 的，直接挑战第 4 关。过了，前三关算过；没过，退回第 2 关，不用从跟读重来。
- 过关由系统自动判断，没有阈值设置。
- 同一关最多试 2 次，还没过就记为待复习，继续往前走，不卡住。待复习的第二天先练。

### 4. 提示阶梯

每一关都按同样的顺序给提示，先自己说，卡住了才一层层往下给：

1. 不显示任何提示。
2. 卡住（大约 5 秒没开口，或者点“提示”）→ 显示 2–3 个英文关键词。
3. 还卡住 → 显示参考回答的英文前半句。
4. 还卡住 → 显示中文意思，再用英语说一遍。

用了第 3 或第 4 层的这一次，算练过，不算过关。

第 2 关例外（2026-12-16 试用后改）：单句回忆练的是别人写好的句子，不告诉要说什么就开口，等于让人猜；提示一层层加也只是增加选择。所以第 2 关的题目就是这一小段的中文，没有提示阶梯：不会就按 H（或者 10 秒没开口），直接看答案、听一遍、藏起来再说一遍，算练过，不算过关。“不给中文、自己组织语言”放到第 3、4 关。

### 5. 互动表达

二三十句互动表达，让面试从一问一答变成有来有回，这也是面试里 B2 和 C1 最明显的差别。

- 单独做成一个单元，用第 1、2 关的方式练熟。第 2 关的提示是英文的情境描述（比如“The question is vague.”），不是中文翻译。
- 第 5 关里，AI 偶尔故意制造需要这些表达的情况：问一个比较模糊的问题，或者对方案提出质疑。
- 反馈里看有没有在合适的地方用上。
- 内容是通用英语，不涉及个人信息，放在仓库里（`builtin/interaction.md`，格式和现有内容文件一样，情境写在“注意点”一栏）。不放在 `content/` 下，因为部署时那个文件夹常常换成自己的笔记文件夹。
- 只收正确、自然的英文。

初稿（第一次交付前确认）：

| 类别 | 情境提示 | 表达 |
|---|---|---|
| 争取思考时间 | You need a moment to think. | That's a good question — let me think about it for a second. |
| | Your thoughts are scattered. | Let me take a moment to organize my thoughts. |
| | The answer depends on trade-offs. | Give me a second to think through the trade-offs. |
| 确认问题 | The scope of the question is unclear. | Just to make sure I understand, are you asking about the ranking stage or the whole pipeline? |
| | A term in the question is vague. | Could you say a bit more about what you mean by real time? |
| | You missed the end of the question. | Sorry, could you repeat the last part of the question? |
| 先给结构 | You're starting a long answer. | I'd break this into three parts: the data, the model, and serving. |
| | You want to go from broad to specific. | Let me start with the big picture, and then go into the details. |
| | The system has two sides. | I'll cover the offline side first, then the online side. |
| 确认深度 | You've finished an overview. | Would you like me to go deeper into the ranking part? |
| | You're not sure how detailed to be. | Is this the right level of detail, or should I zoom in? |
| | You can go two ways next. | I can talk about the training setup next, or move on to serving. Which would be more useful? |
| 礼貌地表达不同看法 | The interviewer suggests something that didn't fit your case. | I see your point, but in our case the latency budget was the bigger constraint. |
| | The interviewer raises a risk. | That's a fair concern. One way to handle it would be to add a fallback model. |
| | The interviewer prefers a simpler design. | I agree that's simpler. The trade-off is that we'd lose some personalization. |
| 自我纠正 | You just said something wrong. | Actually, let me correct that. |
| | You used the wrong term. | Sorry, I misspoke. I meant precision, not recall. |
| | Your last sentence came out messy. | Let me rephrase that more clearly. |
| 坦诚没做过 | You haven't used that technology. | I haven't worked with that directly, but here's how I'd approach it. |
| | You don't know the tool but know the problem. | I'm not familiar with that tool, but I've solved a similar problem in a different setup. |
| | You can't recall an exact number. | I don't remember the exact number, but it was around ten percent. |
| 总结与过渡 | You're wrapping up an answer. | To sum up, the main idea is to keep the online model simple and push the heavy work offline. |
| | You're moving to the next part. | So that covers the data side. Next, let me talk about the model. |
| | You've finished answering. | Does that answer your question? |

### 6. 反馈

分技术和语言两栏，每次最多两条最值得改的，然后再说一遍。

| 栏 | 看什么 | 来源 |
|---|---|---|
| 技术 | 概念对不对；答没答到问的点 | AI 判断，只指出明显的错误和漏答，不挑专业细节 |
| 语言 | 发音和流利度 | Azure 发音评估（现有） |
| 语言 | 表达自然不自然、语法、有没有用上互动表达 | AI 判断 |

- 不复述说错的句子，直接给更自然的说法，只展示正确的英文。
- 不显示总分，关卡只有通过和未通过。
- 给出更自然的说法后，重新回答同一个问题，而不是照着读。
- 好的新表达存进 Dicta 自己的补充题库（数据库里，不写回内容文件），以后作为第 1、2 关的材料。

### 7. 题库来源

至少一半来自用户自己的简历和项目，因为真实面试里追问最密集的就是项目深挖。

| 类别 | 来源 | 现状 |
|---|---|---|
| 项目深挖 | 用户的简历和项目经历 | 待整理 |
| 系统设计 | 现有约 100 句（10 节，每节有讲解和面试官追问） | 已有，按节自动变成单元 |
| 行为面试 | 用户的行为面试故事 | 待整理 |
| 互动表达 | 第 5 节的 24 句 | 初稿已有 |

- 项目和行为面试的素材是私人内容，只放在不提交的内容文件夹里，不进公开仓库。
- 参考回答只根据真实做过的事来写，不让 AI 编。
- 不常见的缩写写全称，AUC、CTR 这类常见的可以保留。

### 8. 交付顺序

原方案的 7 步合成 4 次交付。每次都能单独用，实际用上一周再做下一次。

| 次 | 内容 |
|---|---|
| 1 | 单元（由现有内容按节自动生成）、第 2 关回忆、提示阶梯、互动表达单元 |
| 2 | 第 3、4 关；技术和语言两栏反馈（接 AI 判断）；第 2 关开始接受等价说法 |
| 3 | 第 5 关：只放音频的追问，最多澄清一次 |
| 4 | 项目深挖和行为面试单元（素材到了就能做，不依赖 2、3） |

测评基线要在第 1 次交付上线之前录好，不然以后的进步分不清是哪次改动带来的。

第 5 关做出来之前，可以先用通用 AI 的语音对话练“答完一段，被追问一次”。

### 9. 不做

其他场景（会议、社交）、实时打断式对话（第 5 关的澄清最多来回一次）、自研音素评分、更多游戏化、任何新的设置项、学习仪表盘、完整模拟面试。

---

## 二、第一次交付的设计说明

### 10. 单元从哪来

现有内容文件已经是按面试顺序写的：10 节，每节先是讲解（独白），再是面试官追问；“注意点”一栏记着这句属于哪一段（“对话 1.3”“独白 2.1”“追问 2.6”），以及面试官在这句之前说的话（“面试官：……”）。

- 一节就是一个单元，共 10 个。单元里的句子按内容文件的顺序排。
- 关键表达：每句“表达”一栏按“；”拆开的短语。类别是“句子”、整句当成表达的几条，按整句的实词判断（说出七成算过）。
- 面试官的话：从“注意点”里拆出来，作为这句之前的提问。
- 互动表达单独一个单元，放在 `builtin/interaction.md`（仓库里有）。
- 内容文件的格式和生成流程不变。单元在加载内容时算出来，不存数据库。
- 第 4 关要用的“单元开场问题”现在内容里没有，第二次交付时再定：在原笔记里每节加一句，或者让 AI 生成一次存下来。

### 11. 第 2 关怎么练（2026-12-16 第二版）

**小卡**：超过 12 个词的句子按要学的短语切开，每个短语一张卡，只练它所在的那一小段（`units.cards_of`）。开头的 so、or、then、and 去掉，补上句号或问号，读起来是完整的一句。同一小段里的几个短语共用一张卡。互动表达和整句判断的句子不切。现有内容切完是 141 张卡，中位数 8 个词，最长 19 个（整句中位数 17 个，最长 27 个）。

屏幕上只有：
- 第几单元、第几句、第几段。
- 面试官的话（只在这句的第一张卡前放一次，只放音频，答完才显示文字）。
- “要说的意思”：这一小段的中文（第一次用到时翻译，存下来）。

不会：按 H，或者 10 秒没开口，显示答案并读一遍，然后藏起来再说一遍。这一遍算练过。

说的时候：每停顿约 0.4 秒，刚说的那一段就先送去转写（OpenAI），说完只剩最后一段，文字很快就齐。Azure 同时做无参考评测，发音和流利度只作参考，也作转写失败时的备用。

判断（`judge.py`）：把这一小段的英文、中文、要学的短语和转写交给 AI，回来：
- 意思分（0–100）：80 以上算意思对上了，换个说法也算。
- 表达分（0–100）：语法和自然程度，只作参考。
- 改好的说法：在用户自己那句上做最少的改动；本来就对就原样。
- 最多两条中文建议；要学的短语没用上，提一句它可以怎么用。
没配 OpenAI 或判断失败时，退回短语比对。

答完以后显示：过没过和两个分数；“你说的”，要删的词划掉、要加的词标绿；“改好的”；建议；原句（要学的短语标出来）；以及说完多久出的结果。用户明确要求看自己说了什么，所以这里显示识别到的原话，最显眼的是改好的说法。

接下来：
- 过关、也没什么要改：自动下一句。
- 过关但有改动，或者没过：停下来等回车，给时间看。
- 第一遍没过：回车后读一遍改好的说法，藏起来再说一遍（只算练过），然后下一句。

### 12. 进度怎么算

- 一张卡第一遍、没看答案、意思分 80 以上，就过了。
- 句子的第 2 关：它的每张卡都过了。切卡之前存的整句记录，算这句每张卡的。
- 单元的第 2 关：单元里每句都过了。
- 单元的当前关卡由练习记录算出来，不单独存，旧数据不用迁移。
- 新的互动表达是 0 星，先走第 1 关（现有的跟读），★ 以后进第 2 关。

### 13. 首页和一次练习

首页一个主按钮“继续”，旁边写清这次练什么（比如“第 3 单元 · 回忆 · 第 4–10 句”），按回车就开始。一次练习依次是：

1. 待复习的卡，最多 5 张。
2. 互动表达，每次 3 句（新句先跟读，学过的回忆）。
3. 当前单元接下来的卡，最多 8 张，接着上次停下的地方。

练完照旧接这组里说错的词（#31 的尾巴）。“加练一组”（#35）保留，还是跟读。原来的“今日练习”不再放在主按钮上。连续天数改为当天完成一次“继续”就算。

### 14. 改动范围

| 文件 | 改什么 |
|---|---|
| `parser.py` | 从“注意点”拆出段落编号和面试官的话 |
| `units.py`（新） | 把句子按节组成单元，算关键表达；读入互动表达 |
| `db.py` | 新表 `recall_attempts`（句子、日期、用到第几层提示、第几遍、短语说中几个、过没过、转写、发音分）；算单元当前关卡、待复习、下一次练什么 |
| `app.py` | `/api/next`（这次练什么）、`/api/recall-attempts`（记一次回忆） |
| `static/match.js` | 短语宽松匹配：单复数、-ed、-ing、大小写、连字符 |
| `static/vad.js` | 回忆时开口前的静音不结束录音，而是到 5 秒发出“该给提示了” |
| `static/app.js` | 回忆卡片、提示阶梯、两遍规则、首页“继续” |
| `builtin/interaction.md`（新） | 24 句互动表达 |
| 测试 | 单元生成、短语匹配、关卡计算、下一次练什么、提示阶梯的浏览器检查 |

现有的练习记录、星级、问题词、测评都不动。

### 15. 已确认（2026-12-16）

- 第 3 节过关标准的默认值、第 5 节互动表达初稿，按文档里的来。
- 句子的第 2 关过一次就算，隔天的间隔交给第 3、4 关。

### 16. 实现时补充的细节

- 回忆时开口前 10 秒没声音就显示答案；其余照常（说完自动结束）。
- 屏幕上的“▶ 听”和空格在答完之前只重播面试官的话，E 键不读表达，答案不会被提前读出来。
- 转写只把这一小段的技术词当提示，不把整句给模型，免得它照着答案“听”。
- 判断每次都要等，所以默认用快模型加最快的服务档（`OPENAI_JUDGE_MODEL=gpt-6-astra`，`OPENAI_JUDGE_TIER=ultrafast`，8 秒超时）；这个 key 用不了就自动改用 `OPENAI_TEXT_MODEL` 标准档，并且不再试快的。每次都记下“停止后几秒出文字、几秒出结果、转写了几段”（`score_timing`），答完的卡片底部也分开显示转写和判断各用了几秒。
- 说完多久算结束（2026-12-16 第三版）：按这张卡的长度估计说话时间（以前误用了整句，几乎每次都等满 4 秒）；听到这张卡的结尾马上结束，否则停 1 秒结束，刚开口时停 2 秒。最后一段转写不带结尾那段停顿。Azure 的参考分不再等，判断先走，分数到了再补上。
- 改好的说法临时加进可朗读的句子里，第二遍前可以读出来。
- 回忆不进问题词单练，练完照常接跟读里说错的词。
