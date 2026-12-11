# 调查辅助程序

这些脚本只处理已明确的计算口径；不自动识别误填、删除答卷、决定人数门槛和箭头区间、判定网页快照时效或归类评论。工作步骤和历史案例见 [SKILL.md](../SKILL.md)。

以下命令假定终端当前目录为本 Skill 的目录 `skills/anime-survey/`。实际数据文件和输出请使用本地私有目录或其绝对路径。示例完全是合成数据，不是历史问卷。Python 3.10+（仅 Excel 检查额外使用 `openpyxl`），榜单脚本需要 Node.js 20+ 和完整 EasyVote 仓库。无需安装 Python 大型数据分析依赖；绘图按需要自行使用 matplotlib 等。

## 1. 原始表与统一明细

~~~bash
python scripts/survey_stats.py inspect "原始问卷.xlsx" -o headers.json
~~~

Excel 检查需要 `python -m pip install openpyxl`；UTF-8 CSV 不需要额外依赖。可用 `--header-row 2` 指定实际表头。输出工作表、数据行数、原列号、标题、单元格类型统计及最高频的 12 种值。AI 根据真实表格识别题型与缺失编码，再将数据转换为下列统一格式。不要把此频数摘要当作原始数据替代物。

完整样例：[survey.json](../examples/survey.json)。

| 顶层字段 | 每项必需字段 |
|---|---|
| `works` | `id`、`title` |
| `respondents` | `id`、`eligibleWorkIds`（此人实际可以评分的作品 ID 集合） |
| `ratings` | `respondentId`、`workId`、`score`（有效整数 1—10） |
| `favorites` | `respondentId`、`workId`、`rank`（有效整数 1—5） |
| `questions`（评论统计需要） | `id`、`workIds`（题组作品） |
| `comments`（评论统计需要） | `respondentId`、`questionId`、`text`（留空用空字符串）、可选 `category` |
| `respondents[].eligibleQuestionIds`（评论统计需要） | 实际可填写的题组 ID 数组 |

ID 为非空字符串，在本次调查及已经确认的历史对应关系中保持稳定。评分与 Top5 未填写项不生成记录；主观题则需为每个实际填写机会生成一条记录，包括留空格。这样补丁的实际机会不会被错误当作全体答卷者都拥有。保留原始行列及必要来源字段作为附加字段。作品顺序按问卷；不要在初步统计前用人数门槛过滤。脚本会拒绝重复 ID、同一人同一作品重复记录、非法分数和重复名次；不会猜测缺失编码。

## 2. 统计与敏感性试算

~~~bash
python scripts/survey_stats.py summarize survey.json -o initial.json
python scripts/survey_stats.py low-votes survey.json --min-mean 7 --max-vote 6 -o low-votes.json
python scripts/survey_stats.py sensitivity survey.json --exclude exclusions.json -o trial.json
python scripts/survey_stats.py summarize survey.json --exclude exclusions.json -o formal.json
~~~

- `summarize` 输出所有作品的均分、人数、总体 SD、频数、极值、喜爱积分、TOP5 人数、名次频数；所有人的评分覆盖率、频数、众数及占比、排除自身的有符号/绝对偏差、比较次数等。必须阅读 `respondents`，尤其检查高覆盖率与高分值集中度的组合。
- `low-votes` 的两个界限仅为调用示例，按实际问题调整。输出满足最低作品均分条件的作品、低分原始记录、按填写者计数及频数。
- `sensitivity` 返回 `before`、`after` 和受影响作品的统计变化；用于确认前的试算。若需比较实际榜单，继续使用两份结果的 `works` 作为榜单输入。
- 排除文件为 JSON 数组。每个选择器必须有 `respondentId`，可增加 `workId`、`score`，同一选择器内各条件同时匹配。例如 `[{"respondentId":"p1","score":5}]`。单独使用填写者 ID 仅用于排除整份评分的敏感性试验。无匹配条件会报错，重复选择同一评分只排除一次。脚本从不修改输入文件、Top5 或评论。
- 正式计算使用已经得到确认的排除文件；不存在已确认排除项时省略 `--exclude`。

## 3. 批量取得 Bangumi 快照

先按 SKILL.md 确定实际条目 ID，映射文件为数组，例如 `[{"id":"a","subjectId":12345}]`（ID 仅示意）。

~~~bash
python scripts/bangumi.py batch confirmed-ids.json --out-dir bgm-snapshot
~~~

顺序请求，同一 ID 只请求一次；临时错误有限重试。输出目录必须不存在。逐条保存原始响应 `subject-<ID>.json`，以及 `report.json`（作品 ID、来源、请求时间、频数合计、公布人数、重算均分/SD、一致性检查）。`status` 为 `ok`、`review` 或 `error`；`ok` 只表示内部一致，不表示数据最新。

按照第 05 步复查网页时效及异常项，从确认采用的来源生成独立的 `accepted-bgm.json`：顶层 `works` 数组，每项包含统一的 `id`、`bgmScore`、`bgmStdDev`（不能得到时留空），并保留来源、人数、时间及采用理由。不要直接将批量快照报告当作已确认的 BGM 数据。

## 4. 历史对照与分布

~~~bash
node scripts/rankings.mjs join formal.json historical.json accepted-bgm.json joined.json
python scripts/distribution.py joined.json --left score --right bgmScore --min-voters 8 --tails 5 10 -o score-distribution.json
python scripts/distribution.py joined.json --left stdDev --right bgmStdDev --min-voters 8 --tails 5 10 -o sd-distribution.json
~~~

历史文件为 `{"works":[{"id":"a","score":7.5,"voters":4}]}` 的形式。若没有历史或 BGM 数据，可在对应参数位置写 `-`。join 仅按已确认的统一 ID 合并，不进行标题模糊匹配；输出匹配情况、缺失和只存在于外部表的 ID。

分布程序接受任意两个实际数值字段；输出全量可比记录、正/负/零差数量、左右两组跨作品均值和 SD、差值统计、排序列表、按大小排序的相邻空档（含两侧作品）、指定两端人数的分组统计及遗漏原因。两端大小必须不重叠，应根据实际候选数设定。示例的 8、5、10 都不是默认分析决策。

AI 根据实际输出选择散点图和进一步分析。程序不返回自动推荐阈值。中期变化使用 `--left score --right midseasonScore`；如果需要历史资格过滤，先由 AI 根据两期人数规则选取对应可比记录。喜爱排名差直接使用榜单试排报告中的 `fullFavoriteRanking`（含所有有票作品、喜爱名次、评分名次及 `delta`），不同排名总体不得混用。

## 5. 候选榜单、阈值试排与正式 JSON

参考 [ranking-config.json](../examples/ranking-config.json)，只用于六榜版本格式说明。实际配置需明确本期 `minVoters`、使用变化榜时的 `historicalMinVoters`、需要的 `modes` 及每种模式的标题、副标题和实际阈值。不需要的模式从配置中删除。四榜旧版本需使用其旧阈值字段，见 SKILL.md 第 10.2 节；下表列出直接调用所需名称。

| 模式 | 四榜版字段 | 六榜版字段 |
|---|---|---|
| red | `redDown`、`redUp` | `scoreBgmDown`、`scoreBgmUp` |
| black | `blackDown`、`blackUp` | 同上（独立项目参数） |
| favorite | `favoriteDown`、`favoriteUp` | 同左 |
| controversy | `controversyHighDown/Up`、`controversyLowDown/Up`（四个字段） | `controversyDown`、`controversyUp` |
| midseason-change | 不支持 | `midseasonDown`、`midseasonUp` |
| bgm-deviation | 不支持 | `scoreBgmDown`、`scoreBgmUp` |

~~~bash
node scripts/rankings.mjs sweep joined.json config.json voters-trials.json 6 7 8
node scripts/rankings.mjs compare joined.json candidate-configs.json arrow-trials.json
node scripts/rankings.mjs build joined.json config.json final-rankings
~~~

`sweep` 将末尾给出的门槛逐一试排；`compare` 接受完整配置数组（可为每份配置增加 `label`），可试验不同人数门槛或不同阈值。输出包括全量合格评分排名、完整喜爱排名及实际展示条目和箭头、平票 ID、相对第一组方案的入选/退出/名次和箭头变化。应据此制作用户需要的可读表格，并与真实散点图结合决定规则。

`build` 输出新目录中的 `report.json` 和通过检查的各模式 JSON，后者可直接导入 EasyVote。它直接使用当前仓库的 `web/src/poster-model.js` 排序及判断箭头；旧版不认识六榜模式时明确报错，不复制或猜测另一套算法。即使某榜未能输出，报告仍保留实际试排结果及原因（不足十项、缺失对照、涨跌/偏高偏低分区符号不符等）。不要将未生成的榜单冒充成品；核实原因后根据实际需要调整或与用户讨论。喜爱候选本身独立于评分资格，但其评分排名以完整合格评分榜计算，缺失名次时报告，不伪造名次。平票采用模型的稳定输入顺序并显式列出相同指标的 ID。正式 JSON 只包含统计字段，不替换已完成的视觉配置；更新旧海报见第 10.4 节。

## 6. 评论统计

~~~bash
python scripts/comment_stats.py survey.json -o comments-summary.json
python scripts/comment_stats.py survey.json --exclude exclusions.json -o comments-summary-clean.json
~~~

分类之前，非空内容可不写 `category`（脚本标为 `unclassified`）；留空自动为 `blank`。阅读逐格原文之后明确填入 `true`、`low`、`placeholder` 或 `blank`，含义见第 11 步。脚本不做语义分类。

输出总机会数、各类格数和两个分母占比、非空/宽松有效/真正评论的参与率及字数统计、长度中位数、长评占比、前三位集中度，逐人、逐题组统计，并以清洗后的有效评分作为观看情况的近似依据。未分类时宽松和真评论统计不完整，先看 `classificationComplete`。原始格数和字符数不会因后续作品归属拆分而增加。评论原文、发布稿与鸣谢仍按 SKILL.md 逐步审阅处理。

## 测试

~~~bash
python -m unittest discover -s tests -p 'test_*.py'
node --test tests/rankings.test.mjs
~~~

测试只使用合成数据和模拟 HTTP 响应，不访问实际问卷或 Bangumi。六榜专属测试在检出六榜模型时运行。GitHub Actions 仅执行代码回归测试。
