import { strToU8, zipSync } from 'fflate';

// This exporter only needs plain cells, widths, a frozen header and a filter.
// User-provided strings are inline text, including anything starting with '='.
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relation = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const format = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
function xml(value) {
    return String(value ?? '').replace(/[\p{Cc}\p{Cs}\uFFFE\uFFFF]/gu, c =>
        ['\t', '\n', '\r'].includes(c) ? c : '\uFFFD')
        .replace(/_x[0-9a-f]{4}_/gi, part => '_x005F_' + part.slice(1))
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/\r/g, '&#13;');
}
const columnName = index => String.fromCharCode(65 + index);

function worksheet({ rows, widths, filter }) {
    if (!rows.length || rows.length > 1048576 || widths.length > 26) throw new RangeError('Demasiados datos para la hoja.');
    const last = columnName(widths.length - 1) + rows.length;
    const columns = widths.map((width, i) =>
        '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + width + '" customWidth="1"/>').join('');
    const content = rows.map((row, n) => {
        const cells = row.map((item, col) => {
            const ref = columnName(col) + (n + 1);
            if (typeof item === 'number' && Number.isSafeInteger(item)) return '<c r="' + ref + '"><v>' + item + '</v></c>';
            if (String(item ?? '').length > 32767) throw new RangeError('El texto de una celda es demasiado largo.');
            return '<c r="' + ref + '" s="' + (n === 0 ? 1 : 0) + '" t="inlineStr"><is><t xml:space="preserve">' + xml(item) + '</t></is></c>';
        });
        return '<row r="' + (n + 1) + '"' + (!n ? ' ht="28" customHeight="1"' : '') + '>' + cells.join('') + '</row>';
    });
    return '<worksheet xmlns="' + spreadsheet + '"><dimension ref="A1:' + last + '"/>' +
        '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
        '<cols>' + columns + '</cols><sheetData>' + content.join('') + '</sheetData>' +
        (filter ? '<autoFilter ref="A1:' + last + '"/>' : '') + '</worksheet>';
}

const relationships = links => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    links.map(([type, path], i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + relation + '/' + type + '" Target="' + path + '"/>').join('') + '</Relationships>';

export function makeWorkbook(sheets) {
    const files = {};
    const put = (path, data) => { files[path] = strToU8(declaration + data); };
    const links = sheets.map((_, i) => ['worksheet', 'worksheets/sheet' + (i + 1) + '.xml']);
    put('_rels/.rels', relationships([['officeDocument', 'xl/workbook.xml']]));
    put('xl/_rels/workbook.xml.rels', relationships([...links, ['styles', 'styles.xml']]));
    put('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
        [['sheet.main', 'workbook.xml'], ['styles', 'styles.xml'], ...links].map(([type, path]) =>
            '<Override PartName="/xl/' + path + '" ContentType="' + format + type + '+xml"/>').join('') + '</Types>');
    put('xl/workbook.xml', '<workbook xmlns="' + spreadsheet + '" xmlns:r="' + relation + '"><sheets>' +
        sheets.map(({name}, i) => '<sheet name="' + xml(name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets></workbook>');
    put('xl/styles.xml', '<styleSheet xmlns="' + spreadsheet + '">' +
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>' +
        '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF075D46"/><bgColor indexed="64"/></patternFill></fill></fills>' +
        '<borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf></cellXfs>' +
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
    sheets.forEach((sheet, i) => put('xl/' + links[i][1], worksheet(sheet)));
    return zipSync(files, { level: 4 });
}
