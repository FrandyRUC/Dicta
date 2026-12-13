# Dicta 技术设计

| 项目 | 内容 |
|---|---|
| 版本 | v0.1 |
| 对应 PRD | [PRD.md](PRD.md) v0.1 |
| 日期 | 2026-12-12 |

## 1. 整体结构

```
浏览器（原生 JS）
  ├─ 朗读：Web Speech API（speechSynthesis）
  ├─ 录音：MediaRecorder
  └─ 评分：Azure Speech SDK（有配置时） / Web Speech 识别（简易评分）
        │
        │  /api/items  /api/attempts  /api/progress  /api/speech-token
        ▼
Flask（app.py）
  ├─ parser.py  解析 Markdown 题库（文件变化时自动重读）
  ├─ db.py      SQLite 练习记录、统计
  └─ 向 Azure 换取 10 分钟有效的短期令牌（密钥不出服务器）
```

## 2. 题库解析（parser.py）

- 输入：`CONTENT_FILE` 指向的 Markdown，格式见 `content/sample.md`。
- 先去掉 Google Drive 导出时加的反斜杠转义（`\#`、`\-`、`\*` 等）。
- `## 数字. 标题` 开始一个小节；小节里 7 列的表格行就是一个条目，表头行和分隔行跳过。
- "最值得优先掌握的 25 条"里的加粗短语，按词干重合度匹配到最接近的条目，标记 `top25`。重合度不到 0.5 的不标。
- **条目 id = 例句小写后 SHA-1 的前 10 位**。插入、删除、调整顺序都不影响其他条目的 id；改了某句例句，这一句会被当作新条目，旧记录保留但不再显示。

## 3. 数据（db.py）

只有一张表：

| 字段 | 说明 |
|---|---|
| item_id | 条目 id |
| created_at / day | 本地时间（`America/Vancouver`），`day` 用于"不同的两天"判断 |
| engine | `azure` / `browser` |
| score | 总分（Azure 为 PronScore，简易评分为听懂词的比例） |
| accuracy / fluency / completeness / prosody | Azure 分项分，简易评分为空 |
| problem_words | 问题词列表（JSON，小写） |

状态由记录实时算出，不单独存：

- `new`：没有记录
- `learning`：有记录，但达到 85 分的天数不到 2 天
- `mastered`：达到 85 分的天数 ≥ 2
- `review`：已说顺，但最后一次练习超过 14 天

## 4. 评分

### 4.1 Azure 发音评估

1. 录音结束后，浏览器把录音解码并重采样成 16 kHz 单声道 16 位 PCM。
2. 通过 push stream 送给 Speech SDK，参考文本就是例句，评分制为百分制，粒度到音素，开启漏读/多读检测和韵律评估。
3. 用 LCS 把 Azure 返回的词序列和例句对齐（跳过 Insertion），漏读或准确度低于 60 的词标成问题词。
4. 录音和打分用的是同一段音频，回放听到的就是被评分的那一遍。

> 未在真实 Azure 资源上验证。拿到密钥后需要实测：push stream 方式、静音超时 2 秒是否会截断较长的句子、韵律分是否返回。

### 4.2 简易评分（无 Azure 时）

录音的同时开启浏览器语音识别，结束后用 LCS 比较识别结果和例句，得分为听懂的词所占比例，没对上的词标为问题词。只适用于 Chrome 和 Safari，不评重音和语调。

### 4.3 设计原则落地

- 界面上始终只显示标准例句，问题词在例句上标红，**不显示识别出的文本**。
- 没检测到语音的录音不记成绩。

## 4.4 标准发音（v0.2）

- 服务端调用 Azure 神经网络语音（默认 `en-US-AvaMultilingualNeural`）或 OpenAI TTS 生成 mp3，按"服务商 + 声音 + 文本"的哈希缓存在 `data/audio/`，每句只生成一次。
- `/api/tts` 只接受题库里出现过的例句、表达或单词，防止被当成通用朗读接口滥用。
- 每切到一句，前端预取当前句和下一句，点播放时基本不用等。
- 慢速用音频的 `playbackRate`（保持音高），不重新生成。
- 服务端最多同时向语音服务发 2 个请求，遇到 429 或 5xx 会退避重试（1 秒、2.5 秒、5 秒）；同一段文本同时被请求时只生成一次。
- 单个词改用 OpenAI 的 `tts-1-hd`，输入时补一个句号（"forward."）。`gpt-4o-mini-tts` 读整句自然，但单词输入偶尔会发糊、发嗡。所选声音 `tts-1-hd` 不支持时自动退回主模型。缓存键里带模型和风格版本，改了会自动重新生成。
- 音频响应用 `Cache-Control: no-cache` 加 ETag，每次播放都向服务器确认一下，没变就回 304，文件重新生成后浏览器立刻拿到新的。地址里还带一个 `v` 参数，随声音、模型、风格配置变化，配置一改就换成新地址。（v0.2 曾设成一年不过期，导致换模型后浏览器还在播旧缓存。）
- `python tts.py 文本 --fresh` 删除某条缓存并重新生成，用于处理个别听着不对的音频。
- 单词始终按原速播放，慢速只作用于整句和表达，避免短音频被拉伸后发嗡。
- 前端预取改为逐个请求，用户主动播放的请求不会排在一串预取后面。
- 生成失败时只有这一次退回浏览器朗读，下次播放自动重试；没有任何密钥时显示浏览器声音选择框，优先选 macOS 的 Premium / Enhanced 声音。

## 5. 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/items` | 小节、条目（带状态和成绩）、当前评分引擎 |
| POST | `/api/attempts` | 保存一次评分，校验条目存在、分数在 0–100 |
| GET | `/api/progress` | 总进度、按小节进度、问题词排行、今天录音次数 |
| GET | `/api/tts?text=` | 例句 / 表达 / 单词的 mp3（首次请求时生成并缓存） |
| GET | `/api/speech-token` | Azure 短期令牌；未配置时返回 404 |
| GET/POST | `/login`、`/logout` | 设置了 `DICTA_PASSWORD` 时启用 |

## 6. 部署

Docker + gunicorn，监听 `127.0.0.1:9091`，由 VPS 上的反向代理挂到 `dicta.app.frandyyang.com`。题库目录只读挂载进容器，练习记录在 `./data`。

## 7. 与 PRD 的差异（v0.1）

- 增加了"简易评分"，没有 Azure 密钥也能先用起来。
- 个人题库不放进仓库，仓库只带一份示例；通过 `CONTENT_FILE` 指向 Obsidian 里的原文件，在 Obsidian 里改完刷新页面即可生效。
- v0.2 起标准发音改为服务端神经网络语音，浏览器朗读只作为退路。
