// PPT 处理任务的状态与名称（任务清单、详情页、处理页共用）
export const STEP_LABEL = { translate: '翻译', convert: '黑白底互转', font: '字体统一', fix: 'AI 校验' };
export const TASK_ST = { queued: ['排队中', 'pending'], running: ['处理中', 'running'], pausing: ['暂停中…', 'running'], paused: ['已暂停', 'pending'], stopping: ['正在中止…', 'pending'], choose: ['等你选用', 'choose'], done: ['完成', 'done'], failed: ['失败', 'failed'], stopped: ['已中止', 'pending'] };
/** 整个任务的进度（百分数） */
export const pctOf = (t) => Math.round(100 * Math.min(1, (t.done || 0) / Math.max(1, t.total || 1)));
export const isLive = (t) => ['queued', 'running', 'pausing', 'paused', 'stopping'].includes(t.status);
