# 生成 electron/assets/blank-16x9.pptx：没有上传 PPT 时工作模式用的空白版式（16:9，只有版式、没有页面）
import re, os
from pptx import Presentation
from pptx.util import Emu
from lxml import etree
prs = Presentation(); k = 12192000 / prs.slide_width
prs.slide_width = Emu(12192000); prs.slide_height = Emu(6858000)
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
m = prs.slide_master
for part in [m, *m.slide_layouts]:
    for x in part._element.iter(A + 'off', A + 'chOff'): x.set('x', str(round(int(x.get('x')) * k)))
    for x in part._element.iter(A + 'ext', A + 'chExt'):
        if x.get('cx'): x.set('cx', str(round(int(x.get('cx')) * k)))
theme = next(r.target_part for r in m.part.rels.values() if r.reltype.endswith('/theme'))
t = etree.fromstring(theme.blob)
C = {'dk2': '1F2A44', 'lt2': 'F2F4F7', 'accent1': '1F5FA8', 'accent2': '2E8B8B', 'accent3': '7A8CA3', 'accent4': 'C98A2B', 'accent5': '5B6FB5', 'accent6': '4F8A5B', 'hlink': '1F5FA8', 'folHlink': '6B5B95'}
sch = t.find('.//' + A + 'clrScheme')
for n, v in C.items():
    e = sch.find(A + n)
    for c in list(e): e.remove(c)
    etree.SubElement(e, A + 'srgbClr').set('val', v)
for f in ('majorFont', 'minorFont'):
    e = t.find('.//' + A + f); e.find(A + 'latin').set('typeface', 'Arial'); e.find(A + 'ea').set('typeface', '微软雅黑')
theme._blob = etree.tostring(t, xml_declaration=True, encoding='UTF-8', standalone=True)
names = ['标题页', '标题和内容', '章节页', '两栏内容', '对比', '仅标题', '空白', '内容与说明', '图片与说明', '标题和竖排文字', '竖排标题与文字']
for l, n in zip(m.slide_layouts, names): l._element.cSld.set('name', n)
prs.notes_master  # 建立备注母版：没有它讲解词写不进去
p = prs.core_properties; p.title = ''; p.author = ''; p.last_modified_by = ''; p.comments = ''; p.keywords = ''
prs.save(os.path.join(os.path.dirname(__file__), '..', 'electron', 'assets', 'blank-16x9.pptx'))
