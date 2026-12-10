# panorama-kit · 业务与技术全景图（可复用模块）

为一个“对象”（监测主题、客户、项目、机场 / 航司、企业……）建档：根据已采集的资料，勾勒它的**业务领域模块**和**ICT 技术支撑模块（按技术层）**，只填写资料能证实的事实（每条注明来源），不知道的**留白**；配**分层分级评论**；像 PPT 一样在四个面板中查看；**内容可在中文、英文和小语种（土耳其语、德语、法语、西班牙语）之间切换**（AI 翻译、按语言缓存，结构不变）；可导出 PowerPoint / Word / Markdown / HTML（使用所显示的语言）。

来源：业界动态监测 v0.5（news-monitor）。该应用原样使用这里的文件，并用测试保证两边一致。

## 文件

| 文件 | 放到项目中的位置（建议） | 说明 |
| --- | --- | --- |
| `server/panorama-core.js` | `server/panorama-kit/panorama-core.js` | Node ESM，无框架依赖：领域配置、AI 任务定义（agent-model）、解析与规范化、模拟引擎、导出 |
| `react/PanelGrid.tsx` | `web/src/panorama-kit/PanelGrid.tsx` | 通用 2 × 2 面板：拖动调整大小 / 交换位置、最大化（双击 / Esc 还原）、最小化到停靠栏、重置并记住布局 |
| `react/PanoramaView.tsx` | `web/src/panorama-kit/PanoramaView.tsx` | 全景图查看器：架构图 / 评论 / 详细信息 / 数据源四个面板，点模块联动 |
| `react/panorama.css` | `web/src/panorama-kit/panorama.css` | 样式，使用项目的设计变量（未定义时有浅色默认值） |
| `tests/panorama-core.test.mjs` | `tests/` | 数据契约、模拟引擎、任务定义与四种导出的测试 |

**原样复制，不要就地修改**；领域差异全部通过 `defineDomain()` 与组件参数传入。需要改进时改技能里的文件，再复制回各项目。项目里加一个同步测试（比较项目副本与技能副本是否一致），参见 news-monitor `tests/skill-sync.test.js`。

依赖：React 18；导出需要 `docx`、`pptxgenjs`、`marked`（项目依赖，按需安装）；AI 调用走 **agent-model**（agent-model-connection 技能），不要另写 HTTP 调用。

## 数据契约（PanoramaData）

```jsonc
{
  "overview": "只写已确认事实的概述",
  "business": [{ "id": "b1", "name": "业务模块", "parent": null, "desc": "", "status": "known|partial|unknown",
                 "facts": [{ "text": "一条事实", "refs": [123] }], "vendors": ["相关厂商"] }],
  "ict":      [{ "id": "t1", "layer": "基础设施", "name": "云与数据中心", "parent": null, "desc": "", "status": "…", "facts": [], "vendors": [] }],
  "comments": [{ "level": 1, "scope": "整体 | 模块 id", "text": "评论", "refs": [123] }],   // 1 整体 / 2 领域 / 3 模块
  "gaps": ["尚待确认的方面"]
}
```

规则（`normalize()` 强制执行）：refs 只能是该对象自己的资料 id；没有事实也没有描述的模块降为 `unknown`；`unknown` 模块描述与事实为空（虚线框“待补充（留白）”）。`known` = 多条资料支撑，`partial` = 零星信息。

## 接入步骤

### 1. 领域配置 + 注册 AI 任务（服务端）

```js
import { defineDomain, panoramaTask, normalize, collectRefs, exportPanorama, toMarkdown } from './panorama-kit/panorama-core.js';

const DOMAIN = defineDomain({
  role: '航空业 ICT 咨询分析师',              // 模型扮演的角色
  subject: '航空公司、机场或相关企业',          // 对象是什么
  layers: ['基础设施', '平台与数据', '业务应用', '网络安全', '智能化'],   // ICT 技术层（默认即此）
  businessCount: '6~10', ictCount: '8~14',
  extraRules: [],                            // 额外规则（可选）
  skeleton: { business: [['b1', '航空运营', 'Flight operations', /flight|航班/i]], ict: [['t1', '基础设施', 'Infrastructure', '云与数据中心', 'Cloud & data centre', /cloud|云/i]] },  // 仅模拟引擎用
});
TASKS.panorama = panoramaTask(DOMAIN);      // agent-model 任务：{ system, user, parse, mock }
```

任务输入：`{ topic, description?, terms?, vendors?, sources?: [{name, summary}], items: [{id, kind, title, summary, source, date}], previous?, lang }`。
`lang` 取应用的界面语言（zh / en / tr / de / fr / es），模型按该语言输出。

### 2. 存储与构建

- 表：`panoramas(subject_id PK, data JSON, lang, engine, item_count, last_item_id, created_at, updated_at)`。
- 资料：最多约 160 条，相关度高的优先，其次文档 / 文章，新的在前。
- **↻ 更新**：只取 `id > last_item_id` 的新资料，并把上一版作为 `previous` 传入（保留已确认内容与模块 id）；没有新资料时返回 `unchanged: true`，不调用模型。**重建**：全部资料、不传 `previous`。
- 结果：`normalize(result, 该对象全部资料 id 的 Set)` 后保存。
- 任务空间：写 `生成/全景图.md`（`toMarkdown(view)`）和 `数据/panorama.json`，导入 / 还原任务空间时一并恢复（refs 再过滤一次）。
- 读取接口返回 `{ data, items: {ref: {id, title, url, kind, date, source}}, lang, engine, item_count, updated_at, pending }`；`items` 由 `collectRefs(data)` 取得。

### 2b. 内容语言（中文 / English / 小语种）

- 全景图按生成时的语言建立（原文，`lang` 列）。其他语言是**译本**，存在 `translations` 列（`{ 语言: PanoramaData }`），随任务空间 `数据/panorama.json` 保存与还原（还原时同样 `normalize`）。
- 注册任务：`TASKS.panoramaTranslate = panoramaTranslateTask()`。翻译：`chunkTexts(translationTexts(source))` 逐块调用模型，合并译文后 `applyTranslation(source, texts)`——**只替换文字**，模块 id、refs、状态、厂商不变；模型漏掉的键保留原文。
- 读取时传 `lang`：有译本就返回译本；没有则返回原文并标出 `missing`，由页面发起翻译（`POST …/panorama/translate { lang, traceId }`）。
- **更新 / 重建**后清空译本（下次选择该语言时重新翻译）。
- 导出带 `lang`，使用所显示的语言；导出文档里的固定文字（标题、状态、“概述”等）用 `LABELS[lang]`，六种语言都有。

### 2c. 每日自动更新（随定时检查）

- 检查（定时或手动）完成、AI 识别之后，对本次涉及的每个对象：**每天一次**（`auto_day` 记录当天已更新）、有新资料时执行增量更新（`mode: 'update'`：新事实 + 资料与模块的新关联）；还没有全景图的对象在有资料后自动建立。
- 之前翻译过的语言随后重新翻译（更新会清空译本），切换语言仍然即时。
- 完成后发通知“全景图已自动更新 / 建立：对象（纳入新资料 N 条，已确认模块 M 个）”，点击直达全景图页；模型未配置 / 未允许联网时安静跳过。
- 开关：设置 → 定时任务 “检查后更新全景图”（默认开），全景图页标题栏也有“每日自动更新”开关；手动“↻ 更新”任何时候都可用。

### 3. 接口（建议）

```
GET  /api/<对象>/:id/panorama?lang=en                                      // 返回 { data, lang(所显示), source(原文语言), available[], missing }
POST /api/<对象>/:id/panorama/build      { mode: 'update' | 'rebuild', traceId }   // 走 AI 进度与交互日志
POST /api/<对象>/:id/panorama/translate  { lang, traceId }                  // AI 翻译并缓存
GET  /api/<对象>/:id/panorama/export?format=pptx|docx|md|html&lang=en
```

导出：`exportPanorama({ title, data, items, lang, engine, updatedAt, author }, format)` → Buffer。PowerPoint：概述页、架构图页（蓝 = 已确认，黄 = 部分确认，灰色虚线 = 留白）、每个已确认模块一页、评论与待确认页。

### 4. 页面（前端）

```tsx
import { PanoramaView, PanoramaLangSwitch, panoramaLabels, panelGridLabels } from '../panorama-kit/PanoramaView';
import '../panorama-kit/panorama.css';

<PanoramaView key={subjectId} id="panorama" data={p.data} sources={p.items}
  meta={{ itemCount: p.item_count, pending: p.pending, updatedAt: p.updated_at, engine: p.engine }}
  labels={panoramaLabels(uiLang)} gridLabels={panelGridLabels(uiLang)}   // 面板文字跟随界面语言（六种）
  kindLabel={(k) => KIND_LABEL[k] || k} formatDate={fmtTime}
  onOpenSource={(ref, list) => openItemDetail(ref, list)} />          // 不传则直接打开原文 url
```

页面外壳由项目自己做（遵循本技能的其他规范）：

- 入口：对象的范围菜单中“🏛 全景图”（紧跟“概览”）。
- 标题栏：`🏛 业务与技术全景图` + 对象名；有新资料时显示“N 条新资料”标签；`↻ 更新`、`重建`、🌐 内容语言（`<PanoramaLangSwitch value source available busy onChange />`，选项后缀 ● 原文 / ✓ 已有译本 / … 需翻译；默认 = 界面语言；选择未缓存的语言即发起翻译并显示 AI 进度；显示原文代替所选语言时给出“🌐 生成译文”提示）、`📤 导出 ▾`（PowerPoint / Word / Markdown / HTML，带当前语言）。
- 查看器外包一层 `data-no-i18n`（内容不交给运行时翻译层），面板文字用 `panoramaLabels(界面语言)`。
- 空状态：说明“只填写资料能证实的信息，不知道的先留白”，按钮“🏛 建立全景图”（没有资料时禁用）。
- 构建过程用 AI 进度条 + 折叠的交互日志；完成后通知（建立 / 更新 / 重建 / 没有新资料）。
- 页面左下角 “?” 帮助：四个面板的操作、更新与重建的区别、语言、导出格式。

### 5. 测试

- `tests/panorama-core.test.mjs`（`PANORAMA_CORE=项目里的 panorama-core.js 路径 node --test …`）。
- 后端端到端：建立 → 已确认与留白模块都存在、留白模块无描述 / 事实、refs 合法、有 level 1 评论 → 无新资料时更新返回 unchanged → 四种导出 → 任务空间文件存在。
- 界面自动化：建立全景图 → 点已确认模块看到事实 → 双击标题最大化 → Esc 还原（4 个面板）→ 最小化到停靠栏 → 重置布局 → 内容语言切到 English（翻译、✓ 已缓存）→ 切回原文；切换界面语言后面板标签随之变化。
- 后端端到端：翻译 en / tr 后结构（id、状态、refs）不变、原文不变、`available` 正确、未翻译语言返回 `missing`、按语言导出、任务空间保存译本、重建后译本清空。
