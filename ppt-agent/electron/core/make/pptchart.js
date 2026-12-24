'use strict';
// v3.32 工作模式 PPT 的原生图表：数据表 → 折线 / 柱形 / 条形图（可在 PowerPoint 中“编辑数据”，内嵌工作簿）。
// - chartOf(table)：判断表格能不能画成图（第一列为类别、其余列为同一量级的数字），不能时返回 null（仍画表格）。
// - chartXml(ch, o) / workbook(ch)：图表部件与内嵌的 .xlsx。
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { ZipWriter } = require('../base/zipwriter');

const esc = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** “1,234.5 万元”“38%”“约 12” → { v, unit }；不是单个数字 → null */
function numCell(t) {
  const m = /^\s*(?:约|≈|~)?\s*([+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?|[+-]?\d+(?:\.\d+)?)\s*(%|％|[A-Za-z一-鿿/]{1,6})?\s*$/.exec(String(t ?? ''));
  if (!m) return null;
  return { v: parseFloat(m[1].replace(/,/g, '')), unit: (m[2] || '').replace('％', '%') };
}
const TIME = /^(?:\d{2,4}\s*年?\s*)?(?:(?:Q[1-4]|第?[一二三四1-4]季度|[上下]半年|\d{1,2}\s*月(?:\s*\d{1,2}\s*日)?|第?\s*\d{1,2}\s*周|W\d{1,2}|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?)$|^(?:19|20)\d{2}\s*(?:年|E|F)?$|^\d{4}[-/.]\d{1,2}(?:[-/.]\d{1,2})?$|^\d{1,2}:\d{2}$/i;
const REF = /目标|计划|均值|平均|基准|行业|标准|上年|去年|同期|target|plan|average|baseline|benchmark/i;

function chartOf(table) {
  const header = ((table && table.header) || []).map((x) => String(x ?? '').trim());
  const rows = ((table && table.rows) || []).map((r) => (Array.isArray(r) ? r : [r]).map((x) => String(x ?? '').trim())).filter((r) => r.some(Boolean));
  if (header.length < 2 || header.length > 5 || rows.length < 3 || rows.length > 16) return null;
  const cats = rows.map((r) => r[0] || '');
  if (cats.some((c) => !c) || new Set(cats).size !== cats.length || cats.some((c) => c.length > 24)) return null;
  const series = [];
  for (let k = 1; k < header.length; k++) {
    const cells = rows.map((r) => numCell(r[k]));
    if (cells.some((c) => !c)) return null; // 有“待补充”或文字列：保留表格，不丢信息
    const units = new Set(cells.map((c) => c.unit).filter(Boolean));
    if (units.size > 1) return null;
    const hm = /^(.*?)\s*[（(]\s*([^）)]{1,8})\s*[）)]\s*$/.exec(header[k]);
    const unit = [...units][0] || (hm ? hm[2].replace('％', '%').trim() : '');
    series.push({ name: (hm ? hm[1] : header[k]) || `系列 ${k}`, unit, values: cells.map((c) => c.v) });
  }
  // 一条轴：单位不同或量级差太多的不画在一起
  if (new Set(series.map((s) => s.unit)).size > 1) return null;
  const mags = series.map((s) => Math.max(...s.values.map(Math.abs)));
  if (Math.max(...mags) > 20 * Math.max(1e-9, Math.min(...mags))) return null;
  const time = cats.every((c) => TIME.test(c));
  if (!time && rows.length > 10) return null;
  const longest = Math.max(...cats.map((c) => [...c].reduce((a, x) => a + (x.charCodeAt(0) > 255 ? 1 : 0.55), 0)));
  const type = time && rows.length >= 4 ? 'line' : !time && (series.length === 1 || longest > 7) && !series.some((s) => s.values.some((v) => v < 0)) ? 'bar' : 'column';
  return { type, cats, series, unit: series[0].unit, catName: header[0] };
}
/** 图表的纯文字（检查 / 预览） */
const chartText = (ch) => [[ch.catName || '', ...ch.series.map((s) => s.name)].join(' | '), ...ch.cats.map((c, i) => [c, ...ch.series.map((s) => s.values[i])].join(' | '))].join('\n');

const colName = (i) => String.fromCharCode(65 + i);
/** o = { colors: [fill xml], hi: 高亮的类别序号（单系列条形 / 柱形）, hiColor, tx, muted, line, sz } */
function chartXml(ch, o) {
  const n = ch.cats.length;
  const unitFmt = ch.unit === '%' ? '0.##"%"' : 'General';
  const txPr = (sz, color, b) => `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${Math.round(sz * 100)}" b="${b ? 1 : 0}"><a:solidFill>${color}</a:solidFill>${o.font || ''}</a:defRPr></a:pPr><a:endParaRPr lang="zh-CN"/></a:p></c:txPr>`;
  const cat = `<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$${n + 1}</c:f><c:strCache><c:ptCount val="${n}"/>${ch.cats.map((c, i) => `<c:pt idx="${i}"><c:v>${esc(c)}</c:v></c:pt>`).join('')}</c:strCache></c:strRef></c:cat>`;
  const isLine = ch.type === 'line';
  const labels = (s, k) => {
    if (n * ch.series.length > 24) return '';
    const pos = isLine ? (k % 2 ? 'b' : 't') : 'outEnd';
    return `<c:dLbls><c:numFmt formatCode="${esc(unitFmt)}" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${txPr(o.sz, o.tx, ch.series.length === 1)}<c:dLblPos val="${pos}"/><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>`;
  };
  const sers = ch.series.map((s, k) => {
    const col = o.colors[k % o.colors.length];
    const C = colName(k + 1);
    const sp = isLine ? `<c:spPr><a:ln w="${Math.round(o.sz * 0.2 * 12700)}" cap="rnd"><a:solidFill>${col}</a:solidFill><a:round/></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="8"/><c:spPr><a:solidFill>${col}</a:solidFill><a:ln><a:noFill/></a:ln></c:spPr></c:marker>`
      : `<c:spPr><a:solidFill>${col}</a:solidFill></c:spPr><c:invertIfNegative val="0"/>`;
    const dpt = !isLine && ch.series.length === 1 && o.hi != null && o.hi >= 0 ? `<c:dPt><c:idx val="${o.hi}"/><c:invertIfNegative val="0"/><c:bubble3D val="0"/><c:spPr><a:solidFill>${o.hiColor}</a:solidFill></c:spPr></c:dPt>` : '';
    return `<c:ser><c:idx val="${k}"/><c:order val="${k}"/><c:tx><c:strRef><c:f>Sheet1!$${C}$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${esc(s.name)}</c:v></c:pt></c:strCache></c:strRef></c:tx>${sp}${dpt}${labels(s, k)}${cat}<c:val><c:numRef><c:f>Sheet1!$${C}$2:$${C}$${n + 1}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${n}"/>${s.values.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join('')}</c:numCache></c:numRef></c:val>${isLine ? '<c:smooth val="0"/>' : ''}</c:ser>`;
  }).join('');
  const labelled = n * ch.series.length <= 24;
  const plot = isLine ? `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${sers}<c:marker val="1"/><c:axId val="111111111"/><c:axId val="222222222"/></c:lineChart>`
    : `<c:barChart><c:barDir val="${ch.type === 'bar' ? 'bar' : 'col'}"/><c:grouping val="clustered"/><c:varyColors val="0"/>${sers}<c:gapWidth val="${ch.series.length > 1 ? 70 : 60}"/>${ch.series.length > 1 ? '<c:overlap val="-8"/>' : ''}<c:axId val="111111111"/><c:axId val="222222222"/></c:barChart>`;
  const horiz = ch.type === 'bar';
  const neg = ch.series.some((s) => s.values.some((v) => v < 0));
  const catAx = `<c:catAx><c:axId val="111111111"/><c:scaling><c:orientation val="${horiz ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/><c:axPos val="${horiz ? 'l' : 'b'}"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="${neg ? 'low' : 'nextTo'}"/><c:spPr><a:ln w="9525"><a:solidFill>${o.line}</a:solidFill></a:ln></c:spPr>${txPr(o.sz, o.tx, false)}<c:crossAx val="222222222"/><c:crosses val="autoZero"/><c:auto val="0"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="1"/></c:catAx>`;
  const valAx = `<c:valAx><c:axId val="222222222"/><c:scaling><c:orientation val="minMax"/>${!isLine && !neg ? '<c:min val="0"/>' : ''}</c:scaling><c:delete val="${labelled ? 1 : 0}"/><c:axPos val="${horiz ? 't' : 'l'}"/>${labelled ? '' : `<c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill>${o.line}</a:solidFill></a:ln></c:spPr></c:majorGridlines>`}<c:numFmt formatCode="${esc(unitFmt)}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${txPr(o.sz * 0.9, o.muted, false)}<c:crossAx val="111111111"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>`;
  const legend = ch.series.length > 1 ? `<c:legend><c:legendPos val="t"/><c:overlay val="0"/>${txPr(o.sz, o.tx, false)}</c:legend>` : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:roundedCorners val="0"/><c:chart>${o.title ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${Math.round((o.sz + 2) * 100)}" b="1"/></a:pPr><a:r><a:rPr lang="zh-CN" sz="${Math.round((o.sz + 2) * 100)}" b="1"><a:solidFill>${o.tx}</a:solidFill></a:rPr><a:t>${esc(o.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>` : ''}<c:autoTitleDeleted val="${o.title ? 0 : 1}"/><c:plotArea><c:layout/>${plot}${catAx}${valAx}<c:spPr><a:noFill/></c:spPr></c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr><c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`;
}

/** 内嵌工作簿（PowerPoint “编辑数据”用）→ Buffer */
function workbook(ch) {
  const tmp = path.join(os.tmpdir(), `ppta-chart-${process.pid}-${crypto.randomBytes(6).toString('hex')}.xlsx`);
  const H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const M = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const str = (ref, t) => `<c r="${ref}" t="inlineStr"><is><t>${esc(t)}</t></is></c>`;
  const rows = [`<row r="1">${str('A1', ch.catName || '')}${ch.series.map((s, k) => str(`${colName(k + 1)}1`, s.name)).join('')}</row>`,
    ...ch.cats.map((c, i) => `<row r="${i + 2}">${str(`A${i + 2}`, c)}${ch.series.map((s, k) => `<c r="${colName(k + 1)}${i + 2}"><v>${s.values[i]}</v></c>`).join('')}</row>`)].join('');
  const zw = new ZipWriter(tmp);
  try {
    zw.addBuffer('[Content_Types].xml', `${H}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`);
    zw.addBuffer('_rels/.rels', `${H}<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
    zw.addBuffer('xl/workbook.xml', `${H}<workbook xmlns="${M}" xmlns:r="${R}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`);
    zw.addBuffer('xl/_rels/workbook.xml.rels', `${H}<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
    zw.addBuffer('xl/worksheets/sheet1.xml', `${H}<worksheet xmlns="${M}"><sheetData>${rows}</sheetData></worksheet>`);
    zw.finish();
    return fs.readFileSync(tmp);
  } catch (e) { zw.abort(); throw e; } finally { fs.rmSync(tmp, { force: true }); }
}

module.exports = { chartOf, chartText, chartXml, workbook, numCell, REF };
