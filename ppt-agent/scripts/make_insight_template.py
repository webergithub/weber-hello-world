#!/usr/bin/env python3
"""生成“带蓝色提示词 + 案例内容”的洞察报告模板样例（tests/fixtures/tpl-insight.pptx），给单元测试与渲染对比用。
内容为虚构示例：案例对象“海湾国际机场（示例）”。"""
import sys
from pptx import Presentation
from pptx.util import Inches, Pt, Emu
from pptx.dml.color import RGBColor
from pptx.enum.dml import MSO_THEME_COLOR
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE

BLUE = RGBColor(0x00, 0x70, 0xC0)
DARK = RGBColor(0x26, 0x2D, 0x3A)
RED = RGBColor(0x9B, 0x1C, 0x1C)
GREY = RGBColor(0xF2, 0xF3, 0xF5)
F = '微软雅黑'
p = Presentation(); p.slide_width = Inches(13.333); p.slide_height = Inches(7.5)
blank, only = p.slide_layouts[6], p.slide_layouts[5]

def run(par, t, size=14, color=DARK, bold=False, theme=None):
    r = par.add_run(); r.text = t; r.font.size = Pt(size); r.font.bold = bold; r.font.name = F
    if theme is not None: r.font.color.theme_color = theme
    elif color is not None: r.font.color.rgb = color
    return r

def box(s, x, y, w, h, paras, fill=None, line=False, anchor=None, name=None):
    sh = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(x), Inches(y), Inches(w), Inches(h)) if fill is not None or line else s.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    if fill is not None or line:
        sh.shadow.inherit = False
        if fill is None: sh.fill.background()
        else: sh.fill.solid(); sh.fill.fore_color.rgb = fill
        if line: sh.line.color.rgb = RGBColor(0xBB, 0xBB, 0xBB); sh.line.width = Pt(.75)
        else: sh.line.fill.background()
    if name: sh.name = name
    tf = sh.text_frame; tf.word_wrap = True
    tf.vertical_anchor = anchor or MSO_ANCHOR.TOP
    for i, runs in enumerate(paras):
        par = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        par.alignment = PP_ALIGN.LEFT; par.space_after = Pt(4)
        for r in runs: run(par, *r[:1], **(r[1] if len(r) > 1 else {}))
    return sh

def page(title):
    s = p.slides.add_slide(only); t = s.shapes.title
    t.left, t.top, t.width, t.height = Inches(.6), Inches(.35), Inches(12.1), Inches(.8)
    t.text_frame.text = ''; run(t.text_frame.paragraphs[0], title, 26, RED, True); t.text_frame.paragraphs[0].alignment = PP_ALIGN.LEFT
    t.text_frame.vertical_anchor = MSO_ANCHOR.MIDDLE
    ln = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(.6), Inches(1.18), Inches(12.1), Inches(.04)); ln.fill.solid(); ln.fill.fore_color.rgb = RED; ln.line.fill.background()
    return s

def table(s, x, y, w, h, rows, widths=None):
    g = s.shapes.add_table(len(rows), len(rows[0]), Inches(x), Inches(y), Inches(w), Inches(h)); t = g.table
    if widths:
        for i, v in enumerate(widths): t.columns[i].width = Inches(v)
    for i, r in enumerate(rows):
        for k, c in enumerate(r):
            cell = t.cell(i, k); cell.fill.solid(); cell.fill.fore_color.rgb = RED if i == 0 else RGBColor(255, 255, 255)
            blue = isinstance(c, tuple); txt = c[0] if blue else c
            par = cell.text_frame.paragraphs[0]
            run(par, txt, 13, RGBColor(255, 255, 255) if i == 0 else BLUE if blue else DARK, i == 0 or (k == 0 and not blue))
    return g

B = dict(color=BLUE); H = dict(bold=True, size=16, color=RED)
# 1 封面
s = p.slides.add_slide(blank)
box(s, 0, 0, 5, 7.5, [[('', {})]], fill=RED)
box(s, .5, 2.2, 4.2, 1.4, [[('海湾国际机场（示例）数字化洞察报告', dict(size=28, bold=True, color=RGBColor(255, 255, 255)))]])
box(s, 5.6, 2.4, 7, 2.2, [[('请填写洞察对象的一句话定位：规模、地位、当前最突出的变化（30 字以内）', dict(size=18, color=BLUE))], [('示例：年旅客 4200 万人次的区域枢纽，正在从“扩容”转向“用数据挖潜”', dict(size=14))]])
# 2 摘要
s = page('核心洞察摘要')
box(s, .6, 1.4, 12.1, 5.4, [
    [('请根据后面各页的结论，提炼 3~5 条核心洞察，每条先写判断、再给一个关键数字，不要罗列事实', B)],
    [('示例：', dict(bold=True))],
    [('需求已恢复到 2019 年的 104%，瓶颈从旅客量转到高峰小时容量', {})],
    [('近机位周转时间 72 分钟，比标杆长 14 分钟，是最快能见效的改进点', {})],
    [('2027 年前有 3 个系统到期换代，合计预算约 2.6 亿元，窗口期 18 个月', {})]])
# 3 总体概况：左文字右表格
s = page('一、总体概况：4200 万旅客的区域枢纽，高峰容量已见顶')
box(s, .6, 1.4, 5.6, 2.55, [[('战略定位', H)], [('请搜索官网与年报，说明该机场的定位、所有权与运营主体，以及最新战略规划的关键目标', B)], [('海湾国际机场（示例）由海湾机场集团全资运营，2024 年发布《2030 智慧枢纽规划》，提出旅客满意度进入全球前十。', {})]], line=True)
box(s, .6, 4.15, 5.6, 2.65, [[('近三年关键变化', H)], [('航线网络：', dict(bold=True)), ('请检索近三年新增或恢复的国际航线数量与代表航点', B)], [('基础设施：', dict(bold=True)), ('请检索在建或规划中的航站楼 / 跑道项目、投资额与投产时间', B)]], line=True)
table(s, 6.5, 1.4, 6.2, 3.6, [['指标', '最新值', '同比', '来源'], ['旅客吞吐量', ('请填写最近一年数据',), ('同比增速',), ('注明出处',)], ['货邮吞吐量', ('请填写最近一年数据',), ('同比增速',), ('注明出处',)], ['航班起降架次', '26.8 万架次', '+6.1%', '年报'], ['准点率', '81%', '+3 个百分点', '年报']], [1.6, 1.9, 1.3, 1.4])
box(s, 6.5, 5.2, 6.2, 1.6, [[('小结：', dict(bold=True)), ('用一句话概括该机场当前最核心的矛盾', B)]], fill=GREY)
# 4 数据图表
s = page('二、客流趋势：已超过疫情前，增长来自国际中转')
cd = CategoryChartData(); cd.categories = ['2019', '2021', '2022', '2023', '2024']; cd.add_series('旅客吞吐量（万人次）', (4040, 980, 2150, 3860, 4200))
g = s.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(.6), Inches(1.5), Inches(7.4), Inches(5.2), cd); g.chart.plots[0].has_data_labels = True
box(s, 8.3, 1.5, 4.4, 5.2, [[('数据解读', H)], [('请收集 2019 年以来每年的旅客吞吐量做成图表，并说明恢复程度、增速变化的原因，对比同区域机场', B)], [('2024 年旅客 4200 万人次，为 2019 年的 104%；国际中转占比从 21% 升到 29%，是增长的主要来源。', {})]], line=True)
# 5 数字化与供应商
s = page('三、数字化现状：核心系统已上线，数据仍分散在 7 个系统')
table(s, .6, 1.4, 12.1, 4.2, [['领域', '现状与代表系统', '在位供应商', '机会判断'],
    ['运行协同', ('请从内部资料库与公开招标信息中检索 A-CDM / AOP 建设情况',), ('供应商名称与合同时间',), ('判断换代窗口：高 / 中 / 低，并说明理由',)],
    ['旅客服务', ('检索自助值机、自助托运、人脸通关的部署情况',), ('供应商名称与合同时间',), ('判断换代窗口：高 / 中 / 低，并说明理由',)],
    ['行李系统', '2019 年投用的分拣系统，RFID 覆盖率 60%', '某集成商（示例）', '中：2027 年进入大修期']], [1.7, 4.8, 2.6, 3.0])
box(s, .6, 5.8, 12.1, 1.0, [[('小结：', dict(bold=True)), ('用一句话概括数字化的主要短板与最大的机会', B)]], fill=GREY)
# 6 案例页（与第 5 页同题的示例）
s = page('标杆案例：某枢纽机场用 A-CDM 把放行正常率提升到 88%')
for i, (h, t) in enumerate([('背景与挑战', '高峰小时 58 架次接近容量上限；机位冲突每天 23 次，靠人工电话协调。'), ('做法', '打通空管、航司、地服 7 个系统的数据，建立 16 个里程碑；用机器学习预测推出时刻。'), ('成效', '放行正常率从 79% 提升到 88%；平均滑出时间缩短 3.2 分钟；每年节省燃油约 5200 吨。')]):
    box(s, .6 + i * 4.1, 1.5, 3.9, 3.9, [[(h, H)], [(t, {})]], line=True)
box(s, .6, 5.6, 12.1, 1.2, [[('请从内部资料库中检索与洞察对象最相似的 1 个标杆案例，按“背景与挑战 / 做法 / 成效”改写本页，成效必须有量化数据', B)]], fill=GREY)
# 7 建议
s = page('四、机会与建议：先做机位协同，再推数据平台')
for i, (h, n) in enumerate([('近期（0-6 个月）', '请给出可以马上启动的 2 条行动建议，写清责任方与预期效果'), ('中期（6-18 个月）', '请结合系统到期时间，给出 2 条项目建议，写清预算量级'), ('远期（18 个月以上）', '请结合战略规划给出 1~2 条方向性建议')]):
    box(s, .6 + i * 4.1, 1.5, 3.9, 5.2, [[(h, H)], [(n, B)]], line=True)
s.notes_slide.notes_text_frame.text = '先讲机位协同，再讲数据平台。'
# 8 结束
s = p.slides.add_slide(blank)
box(s, 0, 2.8, 13.333, 1.4, [[('谢谢', dict(size=40, bold=True, color=RED))]]).text_frame.paragraphs[0].alignment = PP_ALIGN.CENTER
p.save(sys.argv[1] if len(sys.argv) > 1 else 'tests/fixtures/tpl-insight.pptx')
