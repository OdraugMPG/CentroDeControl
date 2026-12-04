// Gráficos nativos de Excel (barras) sobre un .xlsx ya generado (exceljs no los crea). Se agregan las partes del gráfico
// (xl/charts), el dibujo de cada hoja (xl/drawings), sus relaciones y los tipos de contenido. Cada serie apunta a celdas de
// la hoja (Excel los recalcula al cambiar los datos) y lleva una copia de los valores para que se vean al abrir.
import JSZip from 'jszip';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const hoja = (n) => `'${String(n).replace(/'/g, "''")}'`;
const colLetra = (c) => { let s = ''; for (let n = c; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
const rango = (h, c, f1, f2) => `${hoja(h)}!$${colLetra(c)}$${f1}:$${colLetra(c)}$${f2}`;
const celda = (h, c, f) => `${hoja(h)}!$${colLetra(c)}$${f}`;

const NS_C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL_DRAWING = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing';
const REL_CHART = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart';
const CT_CHART = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const CT_DRAWING = 'application/vnd.openxmlformats-officedocument.drawing+xml';

const texto = (t, sz, b) => `<c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz}" b="${b ? 1 : 0}"/></a:pPr><a:r><a:rPr lang="es-CL" sz="${sz}" b="${b ? 1 : 0}"/><a:t>${esc(t)}</a:t></a:r></a:p></c:rich></c:tx>`;
const txPr = (sz, color = '404040') => `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz}"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="es-CL"/></a:p></c:txPr>`;
const sinLinea = '<a:ln><a:noFill/></a:ln>';

/**
 * Gráfico de barras.
 * g = { hoja, titulo, horizontal, apilado, cat: { col, desde, hasta, valores[] }, series: [{ nombre, col, valores[], color }],
 *       etiquetas (mostrar valores), desde: { col, fila } (0-based), hasta: { col, fila } }
 */
function chartXml(g) {
  const n = g.cat.valores.length;
  const strCache = (vals) => `<c:strCache><c:ptCount val="${vals.length}"/>${vals.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`).join('')}</c:strCache>`;
  const numCache = (vals) => `<c:numCache><c:formatCode>#,##0</c:formatCode><c:ptCount val="${vals.length}"/>${vals.map((v, i) => (Number.isFinite(Number(v)) ? `<c:pt idx="${i}"><c:v>${Number(v)}</c:v></c:pt>` : '')).join('')}</c:numCache>`;
  const dLbls = g.etiquetas
    ? `<c:dLbls><c:numFmt formatCode="#,##0" sourceLinked="0"/><c:spPr><a:noFill/>${sinLinea}</c:spPr>${txPr(800)}<c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>`
    : '';
  const ser = g.series.map((s, i) => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>`
    + `<c:tx><c:strRef><c:f>${esc(celda(g.hoja, s.col, g.cat.desde - 1))}</c:f>${strCache([s.nombre])}</c:strRef></c:tx>`
    + `<c:spPr><a:solidFill><a:srgbClr val="${s.color}"/></a:solidFill>${sinLinea}</c:spPr><c:invertIfNegative val="0"/>${dLbls}`
    + `<c:cat><c:strRef><c:f>${esc(rango(g.hoja, g.cat.col, g.cat.desde, g.cat.hasta))}</c:f>${strCache(g.cat.valores)}</c:strRef></c:cat>`
    + `<c:val><c:numRef><c:f>${esc(rango(g.hoja, s.col, g.cat.desde, g.cat.hasta))}</c:f>${numCache(s.valores)}</c:numRef></c:val></c:ser>`).join('');
  const grid = '<c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="E5E7EB"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>';
  // barras horizontales: la primera categoría arriba (eje de categorías invertido) y el eje de valores abajo (cruza en el máximo)
  const catAx = `<c:catAx><c:axId val="5001"/><c:scaling><c:orientation val="${g.horizontal ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/>`
    + `<c:axPos val="${g.horizontal ? 'l' : 'b'}"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>`
    + `<c:spPr>${'<a:ln w="6350"><a:solidFill><a:srgbClr val="BFBFBF"/></a:solidFill></a:ln>'}</c:spPr>${txPr(850)}`
    + `<c:crossAx val="5002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>`;
  const valAx = `<c:valAx><c:axId val="5002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/>`
    + `<c:axPos val="${g.horizontal ? 'b' : 'l'}"/>${grid}<c:numFmt formatCode="#,##0" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>`
    + `<c:spPr>${sinLinea}</c:spPr>${txPr(800, '7F7F7F')}<c:crossAx val="5001"/><c:crosses val="${g.horizontal ? 'max' : 'autoZero'}"/><c:crossBetween val="between"/></c:valAx>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
    + `<c:chartSpace xmlns:c="${NS_C}" xmlns:a="${NS_A}" xmlns:r="${NS_R}"><c:roundedCorners val="0"/>`
    + `<c:chart><c:title>${texto(g.titulo, 1200, true)}<c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>`
    + `<c:plotArea><c:layout/><c:barChart><c:barDir val="${g.horizontal ? 'bar' : 'col'}"/><c:grouping val="${g.apilado ? 'stacked' : 'clustered'}"/><c:varyColors val="0"/>`
    + `${ser}<c:gapWidth val="${g.apilado ? 50 : 70}"/>${g.apilado ? '<c:overlap val="100"/>' : '<c:overlap val="-10"/>'}<c:axId val="5001"/><c:axId val="5002"/></c:barChart>${catAx}${valAx}</c:plotArea>`
    + `${g.series.length > 1 ? `<c:legend><c:legendPos val="b"/><c:overlay val="0"/>${txPr(900)}</c:legend>` : ''}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>`
    + `<c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="D9D9D9"/></a:solidFill></a:ln></c:spPr>`
    + `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr><a:latin typeface="Calibri"/></a:defRPr></a:pPr><a:endParaRPr lang="es-CL"/></a:p></c:txPr></c:chartSpace>`;
}

const ancla = (g, i, rid) => `<xdr:twoCellAnchor editAs="oneCell">`
  + `<xdr:from><xdr:col>${g.desde.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${g.desde.fila}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>`
  + `<xdr:to><xdr:col>${g.hasta.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${g.hasta.fila}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>`
  + `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Gráfico ${i + 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>`
  + `<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="${NS_C}">`
  + `<c:chart xmlns:c="${NS_C}" xmlns:r="${NS_R}" r:id="${rid}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`;

const rels = (l) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${l.map(([id, tipo, destino]) => `<Relationship Id="${id}" Type="${tipo}" Target="${destino}"/>`).join('')}</Relationships>`;

/** Agrega los gráficos al libro (buffer .xlsx) y devuelve el buffer nuevo */
export async function agregarGraficos(buffer, graficos) {
  if (!graficos.length) return buffer;
  const zip = await JSZip.loadAsync(buffer);
  // hoja (nombre) -> archivo, según el libro y sus relaciones
  const wb = await zip.file('xl/workbook.xml').async('string');
  const wbRels = await zip.file('xl/_rels/workbook.xml.rels').async('string');
  const destino = new Map([...wbRels.matchAll(/<Relationship\b[^>]*>/g)].map(([t]) => [t.match(/Id="([^"]+)"/)[1], t.match(/Target="([^"]+)"/)[1]]));
  const archivoDe = new Map([...wb.matchAll(/<sheet\b[^>]*>/g)].map(([t]) => {
    const nombre = t.match(/name="([^"]*)"/)[1].replace(/&amp;/g, '&').replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    const rid = t.match(/r:id="([^"]+)"/)[1];
    return [nombre, `xl/${destino.get(rid).replace(/^\/?xl\//, '')}`];
  }));
  let ct = await zip.file('[Content_Types].xml').async('string');
  const porHoja = new Map();
  for (const g of graficos) (porHoja.get(g.hoja) || porHoja.set(g.hoja, []).get(g.hoja)).push(g);
  let nChart = 0, nDraw = 0;
  for (const [h, lista] of porHoja) {
    const archivo = archivoDe.get(h);
    if (!archivo || !zip.file(archivo)) throw new Error(`No se encontró la hoja ${h} para el gráfico`);
    nDraw++;
    const drawRels = [], anclas = [];
    lista.forEach((g, i) => {
      nChart++;
      zip.file(`xl/charts/chart${nChart}.xml`, chartXml(g));
      ct = ct.replace('</Types>', `<Override PartName="/xl/charts/chart${nChart}.xml" ContentType="${CT_CHART}"/></Types>`);
      drawRels.push([`rId${i + 1}`, REL_CHART, `../charts/chart${nChart}.xml`]);
      anclas.push(ancla(g, i, `rId${i + 1}`));
    });
    zip.file(`xl/drawings/drawing${nDraw}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="${NS_A}">${anclas.join('')}</xdr:wsDr>`);
    zip.file(`xl/drawings/_rels/drawing${nDraw}.xml.rels`, rels(drawRels));
    ct = ct.replace('</Types>', `<Override PartName="/xl/drawings/drawing${nDraw}.xml" ContentType="${CT_DRAWING}"/></Types>`);
    // relación de la hoja con su dibujo
    const base = archivo.split('/').pop(), relArch = archivo.replace(base, `_rels/${base}.rels`);
    let sr = zip.file(relArch) ? await zip.file(relArch).async('string') : rels([]);
    const usados = new Set([...sr.matchAll(/Id="([^"]+)"/g)].map((m) => m[1]));
    let rid = 'rIdDraw1'; for (let k = 1; usados.has(rid); k++) rid = `rIdDraw${k}`;
    sr = sr.replace('</Relationships>', `<Relationship Id="${rid}" Type="${REL_DRAWING}" Target="../drawings/drawing${nDraw}.xml"/></Relationships>`);
    zip.file(relArch, sr);
    // <drawing> va después de pageMargins/pageSetup/headerFooter/rowBreaks/colBreaks/ignoredErrors y antes de legacyDrawing/tableParts/extLst
    let sx = await zip.file(archivo).async('string');
    if (!/xmlns:r="/.test(sx.slice(0, 600))) sx = sx.replace(/<worksheet\b/, `<worksheet xmlns:r="${NS_R}"`);
    const tag = `<drawing r:id="${rid}"/>`;
    const m = sx.match(/<(legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b/);
    sx = m ? sx.slice(0, m.index) + tag + sx.slice(m.index) : sx.replace('</worksheet>', `${tag}</worksheet>`);
    zip.file(archivo, sx);
  }
  zip.file('[Content_Types].xml', ct);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export { colLetra };
