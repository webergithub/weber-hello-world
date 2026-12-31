'use strict';
/**
 * 应用菜单与设置的多语言词库（v3.39 全局搜索的第一部分）：每个菜单、页签、按钮、设置项一条，
 * 含各语言名称（zh / en，可继续加语言）、别名（旧名称、同义词）和定位方式。
 * 新增菜单、页签、设置项时在这里加一条；测试会检查菜单与设置分区是否都有对应的词条，E2E 逐条验证能否定位。
 *
 * 定位：view = 打开的页面；click = 依次点击的页签 / 按钮文字；find = 页面中要高亮的文字；help = 帮助指南章节
 */
const E = [];
const M = '菜单', S = '设置';
const add = (id, icon, zh, en, alias, path, to) => { E.push({ id, icon, names: { zh, en }, alias: alias || '', path, ...to }); };
const menu = (key, icon, zh, en, alias, group) => add(`menu.${key}`, icon, zh, en, alias, `${M} / ${group}`, { view: { type: key } });
/** 某页面中的页签、按钮、选项 */
const on = (key, zhPage, rows) => { for (const [k, zh, en, alias, to] of rows) add(`${key}.${k}`, '▫', zh, en, alias, zhPage, { view: { type: key }, find: zh, ...to }); };
const setting = (sec, zhSec, rows) => { for (const [k, zh, en, alias, find] of rows) add(`set.${sec}${k ? `.${k}` : ''}`, '⚙️', zh, en, alias, k ? `${S} / ${zhSec}` : S, { view: { type: 'settings', focus: sec }, find: find || zh }); };

// ---------- 菜单 ----------
const [ORG, REF, FIND, OUT, MAINT] = ['② 整理资料', '③ 提炼知识', '④ 查找与生成', '⑤ PPT处理', '维护'];
const CHAT = `${FIND} / LLMWiki 问答与工作`;
// 别名里保留改版前的菜单名称，按旧名称也能找到
menu('alllib', '🗂', '资料库', 'Library', '所有资料库 文件 资料 文档 all libraries files', ORG);
menu('analytics', '📈', '总览分析', 'Analytics overview', '统计 报表 仪表盘 dashboard statistics', `${ORG} / 资料库`);
menu('groups', '🧩', '相似分组', 'Similar groups', '重复 相似文件 duplicate', ORG);
menu('tags', '🏷', '标签管理', 'Tag management', '标签 label', ORG);
menu('plugins', '🤖', 'PPT_Agent', 'PPT_Agent', '大模型 总结 插件 summary LLM plugin', REF);
menu('llmwiki', '⚗', 'LLMWiki 炼丹', 'LLMWiki distillation', '知识库 炼化 wiki knowledge base ingest', REF);
menu('panorama', '🗺', '全景图', 'Panorama', '业务架构 技术架构 地图 architecture map', REF);
menu('search', '🔍', '智能搜索', 'Smart search', '检索 查找 RAG 问答 find query', FIND);
menu('ask', '💬', 'LLMWiki 问答', 'Ask the wiki', 'LLMWiki 问答与工作 提问 对话 追问 ask chat', CHAT);
menu('work', '🛠', 'LLMWiki 工作', 'LLMWiki work', 'LLMWiki 问答与工作 工作模式 洞察报告 按模板生成 不上传 PPT 从头生成 agent work report', CHAT);
add('menu.generate', '🧩', '挑选现有页面', 'Build a deck from existing pages', '智能生成 生成 PPT 大纲 按页匹配 拼 PPT deck outline generate', `${M} / ${CHAT} / LLMWiki 工作`, { view: { type: 'work', way: 'pick' }, find: '🧩 挑选现有页面' });
add('menu.merge', '🧬', '合成文件', 'Smart merge', '智能合成 合并 combine merge', `${M} / ${CHAT} / LLMWiki 工作`, { view: { type: 'work', way: 'merge' }, find: '🧬 合成文件' });
menu('pptproc', '🎛', 'PPT 处理', 'PPT processing', '黑白底互转 字体统一 翻译 转换 白底 黑底 convert translate font theme', OUT);
menu('notesreview', '✍', '完善讲解词', 'Review speaker notes', '备注 写回 notes', `${OUT} / PPT 处理`);
menu('basket', '🧺', '导出篮', 'Export basket', '导出 收藏 归类 购物车 cart export', `${OUT} / 导出`);
menu('mdexport', '📝', '导出 Markdown', 'Export Markdown', 'md 导出', `${OUT} / 导出`);
menu('monitor', '🕘', '全部任务与历史', 'All tasks and history', '🗂 全部 任务队列 解析历史 queue', '① 解析任务');
menu('recycle', '🗑', '回收站', 'Recycle bin', '删除 还原 恢复 trash restore', MAINT);
menu('logs', '📜', '运行日志', 'Run log', '日志 错误 log error', MAINT);
menu('notices', '🔔', '通知管理', 'Notifications', '消息 提醒 notice', MAINT);
add('menu.task', '📁', '任务概览', 'Task overview', '解析任务 目录 task', `${M} / ① 解析任务`, { view: { type: 'task' } });
add('menu.tmonitor', '⚙️', '解析过程', 'Parsing progress', '解析动态 解析历史 进度 parse progress', `${M} / ① 解析任务`, { view: { type: 'tmonitor', tab: 'live' } });
add('menu.settings', '⚙️', '设置', 'Settings', '配置 选项 偏好 config preferences options', M, { view: { type: 'settings' } });
add('menu.help', '❓', '帮助指南', 'Help guide', '使用说明 手册 教程 manual', M, { view: { type: 'help' } });
add('menu.feedback', '💬', '问题反馈', 'Feedback', '反馈 建议 bug', M, { act: 'feedback' });
add('menu.add', '＋', '添加整机目录', 'Add all local disks', '扫描磁盘 全盘 scan disk', M, { flash: '.add-btn' });
add('menu.adddir', '＋', '添加目录', 'Add a folder', '选择文件夹 新任务 folder', M, { flash: '.add-more' });

// ---------- 页面中的页签与常用按钮 ----------
on('monitor', '全部任务与历史', [
  ['queue', '任务队列', 'Task queue', '排队', { view: { type: 'monitor', tab: 'queue' }, find: '' }],
  ['live', '解析动态', 'Live parsing', '正在解析', { view: { type: 'monitor', tab: 'live' }, find: '' }],
  ['history', '解析历史', 'Parsing history', '历史记录', { view: { type: 'monitor', tab: 'history' }, find: '' }],
]);
on('task', '任务概览', [
  ['tree', '📂 目录', 'Folder tree', '目录树 文件夹 分析所选', { click: ['📂 目录'] }],
  ['slides', '页面视图', 'Page view', '原始页 备注 Markdown', { click: ['页面视图'] }],
  ['files', '文件清单与统计', 'File list and statistics', '文件统计', { click: ['文件清单与统计'] }],
  ['log', '运行日志', 'Task log', '任务日志', { click: ['运行日志'] }],
  ['rescan', '🔍 重新扫描目录', 'Rescan folders', '扫描目录 增量扫描', { click: ['📂 目录'], find: '扫描目录' }],
]);
on('search', '智能搜索', [
  ['ai', 'AI 扩展查询', 'AI query expansion', '大模型 扩展 同义词'],
  ['queue', '＋ 加入队列', 'Add to search queue', '搜索队列'],
  ['filter', '搜索结果过滤', 'Filter search results', '原文 中文 英文 语言 底色 白底 黑底 筛选'],
  ['sort', '搜索结果排序', 'Sort search results', '相关性 最近打开 排序 匹配'],
  ['hist', '🗂 搜索任务与历史', 'Search tasks and history', '搜索历史 历史记录'],
]);
on('analytics', '总览分析', [
  ['recent', '🕒 近期访问 / 修改', 'Recently opened or modified', '最近打开', { click: ['🕒 近期访问'] }],
  ['stale', '💤 长期未打开', 'Not opened for a long time', '冷文件 闲置', { click: ['💤 长期未打开'] }],
  ['stats', '📊 读写统计', 'Read / write statistics', '图表', { click: ['📊 读写统计'] }],
]);
on('tags', '标签管理', [
  ['new', '＋ 新建标签', 'New tag', '添加标签'],
  ['merge', '⧉ 合并', 'Merge tags', '标签合并'],
  ['ops', '🕘 操作记录', 'Tag operation history', '撤销', { click: ['🕘 操作记录'] }],
]);
on('notesreview', '完善讲解词', [
  ['pending', '待写回', 'Pending write-back', '批量写入 PPT 备注', { click: ['待写回'] }],
  ['history', '写回记录', 'Write-back history', '', { click: ['写回记录'] }],
]);
on('mdexport', '导出 Markdown', [['pick', '🗂 从资料库选择文件', 'Pick files from the library', '']]);
on('pptproc', 'PPT 处理', [
  ['trans', '🌐 翻译', 'Translate PPT', '多语言 英文 日文 translation'],
  ['convert', '🌓 黑白底互转', 'Switch dark / light background', '黑底转白底 白底转黑底 统一白底 统一黑底 convert'],
  ['font', '🔤 字体统一', 'Unify fonts', '标题字体 正文字体 字号 font'],
  ['fix', '🪄 AI 校验字体和排版', 'AI layout and font check', '自动修正 排版 校正 美化 对齐 新旧对比 AI校正 layout fix'],
  ['tasks', '📋 PPT 处理任务', 'PPT processing tasks', '多个 PPT 批量 进度 步骤 顺序 拖动 串行', { click: ['📋 任务'], find: '📋 任务' }],
  ['detail', '📋 处理详情与进度', 'Task steps and progress', '每一步 进展 详情 展开 处理中 翻译稿 中间稿 最终稿 逐页 每一页 重做失败的页', { click: ['📋 任务'], find: '📋 任务' }],
  ['used', '📁 上传过的文件', 'Previously used PPT files', '历史文件 复用 再次使用 最近 以前上传', { click: ['上传过的文件'] }],
  ['archive', '📦 归档处理历史', 'Archive finished tasks', '已归档 取消归档 整理 历史', { click: ['处理历史'], find: '已归档' }],
  ['copyset', '复制给其他 PPT', 'Copy settings to other PPT files', '每个 PPT 单独设置 独立 不同步骤 各自'],
  ['upload', '📁 上传 PPT…', 'Upload PPT', '选择文件'],
  ['folder', '🗀 文件夹…', 'Add a folder of PPT files', ''],
  ['out', '结果加入资料库', 'Add results to the library', ''],
  ['history', '🕘 处理历史', 'Processing history', '处理记录 转换历史', { click: ['处理历史'], find: '处理历史' }],
]);
const PICK = { view: { type: 'work', way: 'pick' } }, WRITE = { view: { type: 'work', way: 'write' } };
on('generate', '挑选现有页面', [
  ['make', '🤖 生成大纲', 'Generate outline', '智能生成 规划 AI 生成', { ...PICK, click: ['🤖 大模型生成'] }],
  ['skills', '⚙ 管理 Skill', 'Manage PPT skills', 'PPT 技能 华为 模板 hw ppt', { ...PICK, click: ['🤖 大模型生成'] }],
  ['hist', '🕘 生成历史', 'Generation history', '', { view: { type: 'work', way: 'pick', hist: true } }],
]);
on('merge', '合成文件', [['up', '📁 上传文件…', 'Upload files to merge', '智能合成', { view: { type: 'work', way: 'merge' } }]]);
on('llmwiki', 'LLMWiki 炼丹', [
  ['ingest', '⚗ 炼丹', 'Distill into wiki', '开始炼丹 待炼化 重新炼化', { click: ['⚗ 炼丹'] }],
  ['explore', '🧭 探索', 'Explore', '知识地图 推荐问题', { click: ['🧭 探索'] }],
  ['browse', '📖 浏览', 'Browse wiki pages', '资料页 概念页 标签页 分类页', { click: ['📖 浏览'] }],
  ['craft', '✍ 写作经验', 'Writing patterns', '写法 范例 故事线 页型 越炼越好 patterns', { click: ['✍ 写作经验'] }],
  ['craftprobe', '🔍 试一个主题', 'Try a topic', '匹配度 借鉴 写作经验', { click: ['✍ 写作经验', '🔍 试一个主题'] }],
  ['records', '📚 炼化记录', 'Distillation records', '', { click: ['📚 炼化记录'] }],
  ['lint', '🩺 体检', 'Wiki health check', '断链 孤立页 修复 lint', { click: ['🩺 体检'] }],
  ['log', '📜 日志', 'Wiki log', '', { click: ['📜 日志'] }],
  ['schema', '📐 规则', 'Wiki rules', '停用词 过滤词 schema', { click: ['📐 规则'] }],
  ['dir', '📂 打开 Wiki 目录', 'Open wiki folder', ''],
]);
on('ask', 'LLMWiki 问答', [
  ['proj', '🗂 项目', 'Projects', '新建项目 分类'],
  ['skills', '🧩 技能', 'Skills in use', '选用技能 多选 全选 问答技能 写作技能 skill', { click: ['🧩 技能'], find: '使用的技能' }],
  ['mcp', '🔌 MCP', 'MCP servers', 'MCP 服务 导入 server 外部工具 连接器 tools', { click: ['🔌 MCP'], find: 'MCP 服务' }],
]);
on('work', 'LLMWiki 工作', [
  ['workfiles', '🕘 历史记录（用过的文件）', 'Files used before', '历史文件 上传过的 PPT 选择过的模板 参考附件 history', { ...WRITE, click: ['新的工作', '🕘 历史记录'], find: '从历史记录选择' }],
  ['step', '🧭 分步生成', 'Step-by-step generation', 'plan.md content.md', { ...WRITE, click: ['新的工作'] }],
  ['once', '⚡ 一次生成', 'One-shot generation', '', { ...WRITE, click: ['新的工作'] }],
  ['skills', '🧩 写作技能', 'Work skills in use', '选用技能 工作技能 skill', { click: ['🧩 技能'], find: '使用的技能' }],
]);
on('panorama', '全景图', [['new', '＋ 新的全景图', 'New panorama', '生成全景图']]);
on('plugins', 'PPT_Agent', [
  ['tasks', '选择任务', 'Pick tasks to summarize', '', { click: ['选择任务'] }],
  ['jobs', '进度', 'Summary progress', '总结队列', { click: ['进度'] }],
  ['list', '已生成的总结', 'Generated summaries', '文档总结 解析 MD', { click: ['已生成的总结'] }],
]);
on('recycle', '回收站', [
  ['docs', '📄 文档', 'Deleted documents', '', { click: ['📄 文档'] }],
  ['other', '🗂 其他内容', 'Other deleted items', '删除的会话 技能 标签', { click: ['🗂 其他内容'] }],
]);
on('logs', '运行日志', [
  ['jobs', '⏱ 异步任务', 'Background jobs', '后台任务 暂停 强制关闭 重新启动 job', { view: { type: 'logs', tab: 'jobs' } }],
  ['export', '⇩ 导出日志', 'Export log', '保存日志', { view: { type: 'logs', tab: 'log' } }],
  ['open', '打开日志文件位置', 'Open log file location', '', { view: { type: 'logs', tab: 'log' } }],
]);
on('notices', '通知管理', [['clear', '清空通知', 'Clear notifications', '']]);

// ---------- 设置 ----------
setting('types', '解析文档类型', [['', '解析文档类型', 'Document types to parse', 'PPT Word PDF 类型']]);
setting('startup', '开机启动与后台处理', [
  ['', '开机启动与后台处理', 'Startup and background work', '自启动 autostart'],
  ['auto', '开机时自动启动', 'Start with the computer', '开机自启 boot'],
  ['tray', '开机启动时最小化到右下角图标栏', 'Start minimized to tray', '托盘 tray'],
  ['gpu', '使用图形加速', 'Use hardware acceleration', '黑屏 花屏 显卡 GPU 硬件加速 black screen'],
  ['resume', '启动后自动继续后台处理', 'Resume background work after start', '自动继续 解析 总结'],
]);
setting('watch', '定时监测更新', [
  ['', '定时监测更新', 'Scheduled update check', '增量 每天 监测 watch schedule'],
  ['time', '每天扫描时间', 'Daily scan time', '定时'],
  ['miss', '错过时', 'Catch up missed scans', '补扫'],
]);
setting('procs', '后台 Office 进程', [['', '后台 Office 进程', 'Background Office processes', 'word powerpoint wps 进程 结束 process kill']]);
setting('perf', '资源与优先级', [
  ['', '资源与优先级', 'Resources and priority', '性能 卡顿 慢 performance'],
  ['mem', '内存上限', 'Memory limit', 'memory RAM'],
  ['big', '大文件', 'Large file limit', ''],
  ['yield', '操作界面时解析任务让路', 'Yield to the user interface', '优先级'],
  ['idle', '只在空闲期解析', 'Parse only when idle', '空闲'],
]);
setting('thumbs', '页面截图', [
  ['', '页面截图', 'Page screenshots', '缩略图 原始页 thumbnail'],
  ['engine', '截图引擎', 'Screenshot engine', 'PowerPoint LibreOffice'],
  ['width', '截图宽度', 'Screenshot width', '清晰度 分辨率'],
]);
setting('maint', '相似分组与维护', [
  ['', '相似分组与维护', 'Similar groups and maintenance', '重建索引'],
  ['sim', '内容相似阈值', 'Similarity threshold', ''],
  ['link', '🔗 补算页面关联', 'Recalculate page links', '相关推荐'],
  ['redo', '重新计算标签 / 分组 / 黑白底对应', 'Recalculate tags, groups and themes', ''],
  ['fix', '🔤 修复乱码文字', 'Repair garbled text', '乱码 编码'],
]);
setting('langs', '讲解词小语种', [['', '讲解词小语种', 'Extra languages for speaker notes', '翻译 语言 日文 法文']]);
setting('theme', '界面主题', [['', '界面主题', 'Interface theme', '深色 浅色 跟随系统 dark light']]);
setting('menu', '菜单布局', [
  ['', '菜单布局', 'Menu layout', '隐藏菜单 排序 分组'],
  ['new', '＋ 新建分组', 'New menu group', ''],
]);
setting('keys', '快捷键与滚轮', [
  ['', '快捷键', 'Keyboard shortcuts', '键盘 hotkey keymap'],
  ['preset', '预设方案', 'Shortcut presets', ''],
  ['wheel', '鼠标滚轮', 'Mouse wheel', '滚轮翻页 缩放'],
  ['zoom', 'Ctrl + 滚轮放大 / 缩小页面', 'Ctrl + wheel to zoom', '无级缩放'],
]);
setting('close', '关闭窗口时', [['', '关闭窗口时', 'When closing the window', '退出 最小化 托盘 quit']]);
setting('notices', '已关闭的提示栏', [['', '已关闭的提示栏', 'Dismissed hints', '恢复提示']]);
setting('mail', '反馈邮件', [
  ['', '反馈邮件发送设置', 'Feedback mail', '邮箱 email'],
  ['smtp', 'SMTP 服务器', 'SMTP server', '发件服务器'],
  ['port', '端口', 'SMTP port', ''],
  ['from', '发件地址', 'Sender address', ''],
]);
setting('agent', 'PPT_Agent', [
  ['', 'PPT_Agent · 大模型接入', 'LLM connection', '大模型 API Key 模型 接口 联网 服务商 provider endpoint'],
  ['mode', '调用方式', 'Call mode', '内网大模型 AI 调用脚本'],
  ['timeout', '超时', 'Timeout', ''],
  ['poll', '轮询间隔', 'Polling interval', ''],
  ['auto', '解析完成的文档自动总结入库', 'Summarize parsed documents automatically', '自动总结'],
  ['prompt', '总结提示词', 'Summary prompt', 'prompt 系统提示词'],
]);
setting('plugin', 'AI 调用脚本', [['', 'AI 调用脚本', 'AI script', '脚本 python script']]);
setting('wikiwork', 'LLMWiki 工作模式', [
  ['', 'LLMWiki 工作模式', 'LLMWiki work mode', '工作模式'],
  ['web', '允许工作模式联网搜集', 'Allow web search in work mode', '联网搜索 外部资料 internet'],
  ['url', '搜索地址', 'Search engine address', '搜索引擎'],
  ['steps', '最多步数', 'Maximum steps', ''],
  ['style', '视觉风格', 'Visual style', '华为风格 模板 style'],
  ['design', '生成 PPT 时使用版面组件', 'Use layout components', '卡片 流程 时间线'],
  ['skills', '🧩 编辑技能', 'Edit work skills', '技能 skill'],
]);
setting('notesgen', '讲解词生成', [
  ['', '讲解词生成', 'Speaker notes generation', '讲稿'],
  ['skill', '默认技能', 'Default notes skill', ''],
  ['mgr', '🧩 管理讲解技能', 'Manage notes skills', '技能 skill'],
]);
setting('glossary', '词条', [
  ['', '词条', 'Glossary', '术语 中英对照 同义词 term'],
  ['new', '＋ 新建词条', 'New term', '添加术语'],
  ['apply', '↻ 应用到资料库', 'Apply glossary to the library', ''],
]);
setting('datadir', '数据保存目录', [
  ['', '数据保存目录', 'Data folder', '迁移 切换 备份 存储位置 data directory'],
  ['ask', '启动时询问使用哪个数据目录', 'Ask for the data folder at start', ''],
  ['new', '新目录', 'New data folder', '迁移 搬移'],
]);
setting('data', '数据', [['', '打开数据目录', 'Open data folder', '数据统计 数据库 database']]);

// ---------- 帮助章节 ----------
for (const [k, zh, en, alias] of [
  ['start', '快速开始', 'Quick start', '入门'], ['menu', '菜单结构', 'Menu structure', ''], ['tasks', '添加目录与解析任务', 'Folders and parsing tasks', ''], ['parse', '解析内容说明', 'What is parsed', ''],
  ['library', '资料库', 'Library', ''], ['viewer', '逐页浏览与快捷键', 'Page viewer and shortcuts', '翻页'], ['notes', '讲解词与多语言', 'Speaker notes and languages', ''], ['related', '相关推荐', 'Related pages', '推荐'],
  ['search', '智能搜索', 'Smart search', ''], ['export', '导出篮与导出新 PPT', 'Basket and PPT export', ''], ['mdexport', '导出 Markdown', 'Export Markdown', ''], ['pptproc', 'PPT 处理', 'PPT processing', ''],
  ['compare', '对比窗口与相似分组', 'Compare window and similar groups', '并排对比'], ['analytics', '总览分析与回收站', 'Analytics and recycle bin', ''], ['generate', '挑选现有页面', 'Build from existing pages', '智能生成'], ['tags', '标签与标签管理', 'Tags', ''],
  ['llmwiki', 'LLMWiki 炼丹', 'LLMWiki distillation', ''], ['panorama', '全景图', 'Panorama', ''], ['wikichat', 'LLMWiki 问答与工作', 'LLMWiki chat and work', '问答 工作'], ['plugins', 'PPT_Agent · 大模型解析入库', 'PPT_Agent', ''], ['settings', '设置', 'Settings', ''],
]) add(`help.${k}`, '📖', `帮助：${zh}`, `Help: ${en}`, alias, '帮助指南', { view: { type: 'help', focus: k } });
add('help.versions', '📜', '版本记录', 'Release notes', '更新日志 新功能 changelog', '帮助指南', { view: { type: 'help', focus: 'versions' } });
add('help.reqdoc', '📄', '需求文档', 'Requirements document', '需求规格', '帮助指南', { view: { type: 'help', focus: 'reqdoc' } });

module.exports = { ENTRIES: E, LANGS: ['zh', 'en'] };
