// Reads the CSV text of an order import. It only checks the file as a whole: whether each row
// makes sense (a real date, a known customer) is the background consumer's job (imports.ts).

export const IMPORT_COLUMNS = ["order_date", "customer", "product", "quantity", "unit_price"] as const;
export const MAX_ROWS = 500;
// The text passes through the model's context and must fit in queue messages of 128 KB.
export const MAX_BYTES = 40_000;

// row is the number a spreadsheet shows: the header is row 1, so the first order is row 2.
// cells are in the order of IMPORT_COLUMNS, unless the row has the wrong number of them.
export type CsvRow = { row: number; cells: string[] };

// Something wrong with the whole file. The message goes to the model as it is.
export class CsvProblem extends Error {}

const HEADER_HELP = `The first line must name these columns, in any order: ${IMPORT_COLUMNS.join(",")}. Nothing was imported.`;

export function readOrdersCsv(text: string): CsvRow[] {
  if (new TextEncoder().encode(text).length > MAX_BYTES) {
    throw new CsvProblem(`The file is too large: at most ${MAX_BYTES / 1000} KB per import. Split it into smaller files, each with the header. Nothing was imported.`);
  }
  // Tab, line feed and carriage return are fine. Other control characters mean it isn't text.
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text)) throw new CsvProblem("This isn't plain CSV text: it holds control characters. Nothing was imported.");

  const [header, ...lines] = splitCells(text.replace(/^\uFEFF/, "")); // Excel starts a file with that mark.
  const names = (header ?? []).map((name) => name.trim().toLowerCase());
  // An unknown column is refused, not ignored. A "company" column must never look as if it worked.
  if (names.length !== IMPORT_COLUMNS.length || !IMPORT_COLUMNS.every((c) => names.includes(c))) throw new CsvProblem(HEADER_HELP);
  const places = IMPORT_COLUMNS.map((c) => names.indexOf(c));

  const rows = lines
    .map((cells, i): CsvRow => ({ row: i + 2, cells: cells.map((c) => c.trim()) }))
    // Skip blank lines, but only after numbering, so the numbers still match the spreadsheet.
    .filter(({ cells }) => cells.some((c) => c !== ""))
    .map(({ row, cells }) => ({ row, cells: cells.length === places.length ? places.map((p) => cells[p]!) : cells }));
  if (rows.length === 0) throw new CsvProblem("The file has a header but no orders. Nothing was imported.");
  if (rows.length > MAX_ROWS) {
    throw new CsvProblem(`The file has ${rows.length} orders: at most ${MAX_ROWS} per import. Split it into smaller files, each with the header. Nothing was imported.`);
  }
  return rows;
}

// Splits CSV into rows of cells. A cell in double quotes may hold commas and line breaks, and
// "" inside it stands for one quote.
function splitCells(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && cell.trim() === "") { quoted = true; cell = ""; }
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      rows.push([...row, cell]);
      row = []; cell = "";
    } else cell += c;
  }
  if (quoted) throw new CsvProblem('A double quote (") is opened and never closed, so the rows can\'t be told apart. Nothing was imported.');
  if (cell !== "" || row.length > 0) rows.push([...row, cell]);
  return rows;
}
