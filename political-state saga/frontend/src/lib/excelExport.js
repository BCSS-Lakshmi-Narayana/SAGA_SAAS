import * as XLSX from 'xlsx';

// Excel rejects a sheet name over 31 chars or containing any of these. Declared once so
// the two writers share it rather than each carrying its own copy to drift from.
const SHEET_NAME_BAD = /[\\/:?*[\]]/g;

// Widen each column to fit its longest cell so the sheet is readable without
// dragging borders. Capped so a stray user-agent string doesn't blow the layout.
const autoColumnWidths = (rows) => {
    if (rows.length === 0) return [];
    return Object.keys(rows[0]).map((key) => {
        const longest = rows.reduce((max, row) => {
            const len = String(row[key] ?? '').length;
            return len > max ? len : max;
        }, key.length);
        return { wch: Math.min(Math.max(longest + 2, 10), 50) };
    });
};

/**
 * Write an array of flat objects to an .xlsx download. Object keys become the
 * header row, so build the rows in the order the columns should appear.
 */
export const exportRowsToExcel = ({ rows, sheetName = 'Sheet1', fileName }) => {
    const worksheet = XLSX.utils.json_to_sheet(rows);
    worksheet['!cols'] = autoColumnWidths(rows);

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, sheetName.replace(SHEET_NAME_BAD, '').slice(0, 31));

    const stamp = new Date().toISOString().split('T')[0];
    XLSX.writeFile(workbook, `${fileName}_${stamp}.xlsx`);
};

/**
 * Write several named sheets to one .xlsx download.
 *
 * The brief is a dozen small tables rather than one long one, and a workbook with a
 * sheet per table is what someone actually does the follow-up work in. Sheets with no
 * rows are skipped rather than written empty: an empty sheet looks like a table that
 * failed to export, which is a different thing from a window where nothing happened.
 *
 * @param {{name: string, rows: object[]}[]} sheets
 */
export const exportSheetsToExcel = ({ sheets, fileName }) => {
    const workbook = XLSX.utils.book_new();
    let written = 0;

    for (const { name, rows } of sheets) {
        if (!Array.isArray(rows) || rows.length === 0) continue;
        const worksheet = XLSX.utils.json_to_sheet(rows);
        worksheet['!cols'] = autoColumnWidths(rows);
        XLSX.utils.book_append_sheet(
            workbook,
            worksheet,
            String(name).replace(SHEET_NAME_BAD, '').slice(0, 31),
        );
        written += 1;
    }

    // XLSX.writeFile throws on a workbook with no sheets, which would surface as an
    // unreadable library error rather than "there was nothing to export".
    if (!written) throw new Error('Nothing in this window to export.');

    const stamp = new Date().toISOString().split('T')[0];
    XLSX.writeFile(workbook, `${fileName}_${stamp}.xlsx`);
    return written;
};

export default exportRowsToExcel;
