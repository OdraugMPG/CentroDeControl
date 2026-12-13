// Tablas dinámicas nativas de Excel sobre un .xlsx ya generado (exceljs no las crea completas). Se agrega la caché (origen:
// un rango de una hoja) y la definición de cada tabla; Excel la calcula al abrir el archivo (refreshOnLoad).
import JSZip from 'jszip';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colLetra = (c) => { let s = ''; for (let n = c; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = (t) => `${NS_R}/${t}`;
const CT = (t) => `application/vnd.openxmlformats-officedocument.spreadsheetml.${t}+xml`;
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const rels = (l) => `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${l.map(([id, tipo, destino]) => `<Relationship Id="${id}" Type="${tipo}" Target="${destino}"/>`).join('')}</Relationships>`;

/**
 * origen = { hoja, columnas: [nombre…], filas: [[valor…]…] }  (encabezados en la fila 1 desde la columna A)
 * tablas = [{ hoja, nombre, fila (1-based, esquina de la tabla; dejar arriba filas libres para los filtros),
 *             filas: [columna…], columnas: [columna…], filtros: [columna…], valor: columna, titulo }]  (el valor se cuenta)
 */
export async function agregarTablasDinamicas(buffer, origen, tablas) {
  const zip = await JSZip.loadAsync(buffer);
  const idx = (n) => { const i = origen.columnas.indexOf(n); if (i < 0) throw new Error(`Columna ${n} no está en el origen`); return i; };
  const ejes = new Set(tablas.flatMap((t) => [...t.filas, ...t.columnas, ...t.filtros]));
  // valores distintos de las columnas que se usan en algún eje
  const items = new Map([...ejes].map((n) => {
    const i = idx(n);
    return [n, [...new Set(origen.filas.map((f) => String(f[i] ?? '')))].sort((a, b) => a.localeCompare(b, 'es'))];
  }));
  const campos = origen.columnas.map((n) => (items.has(n)
    ? `<cacheField name="${esc(n)}" numFmtId="0"><sharedItems count="${items.get(n).length}">${items.get(n).map((v) => `<s v="${esc(v)}"/>`).join('')}</sharedItems></cacheField>`
    : `<cacheField name="${esc(n)}" numFmtId="0"><sharedItems/></cacheField>`)).join('');
  const ref = `A1:${colLetra(origen.columnas.length)}${origen.filas.length + 1}`;
  zip.file('xl/pivotCache/pivotCacheDefinition1.xml', `${XML}<pivotCacheDefinition xmlns="${NS}" xmlns:r="${NS_R}" saveData="0" refreshOnLoad="1" createdVersion="6" refreshedVersion="6" minRefreshableVersion="3">`
    + `<cacheSource type="worksheet"><worksheetSource ref="${ref}" sheet="${esc(origen.hoja)}"/></cacheSource><cacheFields count="${origen.columnas.length}">${campos}</cacheFields></pivotCacheDefinition>`);

  let ct = await zip.file('[Content_Types].xml').async('string');
  const agregarTipo = (parte, tipo) => { ct = ct.replace('</Types>', `<Override PartName="/${parte}" ContentType="${CT(tipo)}"/></Types>`); };
  agregarTipo('xl/pivotCache/pivotCacheDefinition1.xml', 'pivotCacheDefinition');

  let wb = await zip.file('xl/workbook.xml').async('string');
  let wbRels = await zip.file('xl/_rels/workbook.xml.rels').async('string');
  wbRels = wbRels.replace('</Relationships>', `<Relationship Id="rIdPivot1" Type="${REL('pivotCacheDefinition')}" Target="pivotCache/pivotCacheDefinition1.xml"/></Relationships>`);
  zip.file('xl/_rels/workbook.xml.rels', wbRels);
  const caches = '<pivotCaches><pivotCache cacheId="1" r:id="rIdPivot1"/></pivotCaches>';
  const m = wb.match(/<(smartTagPr|smartTagTypes|webPublishing|fileRecoveryPr|webPublishObjects|extLst)\b/);
  wb = m ? wb.slice(0, m.index) + caches + wb.slice(m.index) : wb.replace('</workbook>', `${caches}</workbook>`);
  zip.file('xl/workbook.xml', wb);

  const destino = new Map([...wbRels.matchAll(/<Relationship\b[^>]*>/g)].map(([t]) => [t.match(/Id="([^"]+)"/)[1], t.match(/Target="([^"]+)"/)[1]]));
  const archivoDe = new Map([...wb.matchAll(/<sheet\b[^>]*>/g)].map(([t]) => [t.match(/name="([^"]*)"/)[1].replace(/&amp;/g, '&'), `xl/${destino.get(t.match(/r:id="([^"]+)"/)[1]).replace(/^\/?xl\//, '')}`]));

  let n = 0;
  for (const t of tablas) {
    n++;
    const archivo = archivoDe.get(t.hoja);
    if (!archivo) throw new Error(`No se encontró la hoja ${t.hoja}`);
    const eje = (col) => (t.filas.includes(col) ? 'axisRow' : t.columnas.includes(col) ? 'axisCol' : t.filtros.includes(col) ? 'axisPage' : null);
    const pivotFields = origen.columnas.map((col) => {
      const a = eje(col);
      if (a) return `<pivotField axis="${a}" showAll="0"><items count="${items.get(col).length + 1}">${items.get(col).map((_, i) => `<item x="${i}"/>`).join('')}<item t="default"/></items></pivotField>`;
      return col === t.valor ? '<pivotField dataField="1" showAll="0"/>' : '<pivotField showAll="0"/>';
    }).join('');
    const lista = (tag, l) => (l.length ? `<${tag} count="${l.length}">${l.map((c) => `<field x="${idx(c)}"/>`).join('')}</${tag}>` : '');
    const ancho = 2 + (t.columnas.length ? items.get(t.columnas[0]).length : 0);
    const loc = `A${t.fila}:${colLetra(ancho)}${t.fila + 4}`;
    zip.file(`xl/pivotTables/pivotTable${n}.xml`, `${XML}<pivotTableDefinition xmlns="${NS}" name="${esc(t.nombre)}" cacheId="1" applyNumberFormats="0" applyBorderFormats="0" applyFontFormats="0" applyPatternFormats="0" applyAlignmentFormats="0" applyWidthHeightFormats="0" dataCaption="Valores" updatedVersion="6" minRefreshableVersion="3" useAutoFormatting="1" itemPrintTitles="1" createdVersion="6" indent="1" outline="1" outlineData="1" multipleFieldFilters="0" rowHeaderCaption="${esc(t.filas.join(' / '))}" colHeaderCaption="${esc(t.columnas.join(' / '))}">`
      + `<location ref="${loc}" firstHeaderRow="1" firstDataRow="2" firstDataCol="1"${t.filtros.length ? ` rowPageCount="${t.filtros.length}" colPageCount="1"` : ''}/>`
      + `<pivotFields count="${origen.columnas.length}">${pivotFields}</pivotFields>${lista('rowFields', t.filas)}${lista('colFields', t.columnas)}`
      + `${t.filtros.length ? `<pageFields count="${t.filtros.length}">${t.filtros.map((c) => `<pageField fld="${idx(c)}" hier="-1"/>`).join('')}</pageFields>` : ''}`
      + `<dataFields count="1"><dataField name="${esc(t.titulo)}" fld="${idx(t.valor)}" subtotal="count" baseField="0" baseItem="0"/></dataFields>`
      + '<pivotTableStyleInfo name="PivotStyleMedium2" showRowHeaders="1" showColHeaders="1" showRowStripes="1" showColStripes="0" showLastColumn="1"/></pivotTableDefinition>');
    zip.file(`xl/pivotTables/_rels/pivotTable${n}.xml.rels`, rels([['rId1', REL('pivotCacheDefinition'), '../pivotCache/pivotCacheDefinition1.xml']]));
    agregarTipo(`xl/pivotTables/pivotTable${n}.xml`, 'pivotTable');
    const base = archivo.split('/').pop(), relArch = archivo.replace(base, `_rels/${base}.rels`);
    let sr = zip.file(relArch) ? await zip.file(relArch).async('string') : rels([]);
    sr = sr.replace('</Relationships>', `<Relationship Id="rIdPt${n}" Type="${REL('pivotTable')}" Target="../pivotTables/pivotTable${n}.xml"/></Relationships>`);
    zip.file(relArch, sr);
  }
  zip.file('[Content_Types].xml', ct);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
