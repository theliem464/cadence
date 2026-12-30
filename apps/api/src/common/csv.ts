/**
 * CSV helpers — chống CSV injection (formula injection) theo OWASP:
 * ô bắt đầu bằng = + - @ hoặc tab/CR được thêm tiền tố dấu nháy đơn trước khi quote.
 */
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (FORMULA_PREFIX.test(s)) s = `'${s}`;
  // Nếu chứa ký tự điều khiển có thể phá cấu trúc CSV, loại bỏ
  s = s.replace(/\u0000/g, '');
  return `"${s.replace(/"/g, '""')}"`;
}

export function csvRow(values: unknown[]): string {
  return values.map(csvCell).join(',');
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return [csvRow(header), ...rows.map((r) => csvRow(r))].join('\r\n') + '\r\n';
}