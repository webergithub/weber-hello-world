"""每个新写的字，圆体字库里都要有。 用法: python3 tools/glyphs.py （需要 fonttools、brotli）"""
import glob, os, re, sys
from fontTools.ttLib import TTFont
H = os.path.dirname(os.path.abspath(__file__)); F = os.path.join(H, '../../birthday/fonts/')
have = set().union(*[TTFont(f).getBestCmap().keys() for f in glob.glob(F + 'ZCOOLKuaiLe*.woff2')])
text = ''.join(re.sub(r'/\*.*?\*/|(?<!:)//[^\n]*', '', open(f, encoding='utf8').read(), flags=re.S) for f in glob.glob(os.path.join(H, '../src/*.js')) + [os.path.join(H, '../index.html'), os.path.join(H, 'demo-album.js')])
names = re.search(r'T\.ageNames = \[(.*?)\n  \];', open(os.path.join(H, '../../birthday/js/tenup.js'), encoding='utf8').read(), re.S).group(1)
han = {c for c in text + names if '\u3400' <= c <= '\u9fff' or c in '，。！？：、“”《》…—·；（）'}
miss = sorted(c for c in han if ord(c) not in have); print(len(han), '个字，缺', len(miss), ''.join(miss)); sys.exit(1 if [c for c in miss if '\u3400' <= c] else 0)
