/**
 * 관리 시트 읽기 전용 공급자. spreadsheets.get의 fields 마스크로 표시값·메모·링크·chipRuns를 읽습니다.
 * (values.get은 사용자 칩 이메일을 돌려주지 않습니다.) Sheets에는 페이지 토큰이 없어 행 범위를 나눠 읽습니다.
 */
import "server-only";
import { z } from "zod/v4";
import type { ArchiveSheetSource } from "./archive-provider";
import {
  ARCHIVE_COLUMNS,
  ArchiveError,
  EMPTY_CELL,
  type ArchiveColumn,
  type RawArchiveRow,
  type RawCell,
} from "./contracts";
import { googleJson, type GoogleHttpOptions } from "./google-http";

const cellSchema = z.object({
  formattedValue: z.string().optional(),
  effectiveValue: z.object({ numberValue: z.number().optional() }).optional(),
  note: z.string().optional(),
  hyperlink: z.string().optional(),
  textFormatRuns: z
    .array(
      z.object({
        format: z.object({ link: z.object({ uri: z.string().optional() }).optional() }).optional(),
      }),
    )
    .optional(),
  chipRuns: z
    .array(
      z.object({
        chip: z
          .object({
            personProperties: z.object({ email: z.string().optional() }).optional(),
            richLinkProperties: z.object({ uri: z.string().optional() }).optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});
const spreadsheetSchema = z.object({
  sheets: z.array(
    z.object({
      properties: z
        .object({
          title: z.string(),
          gridProperties: z.object({ rowCount: z.number(), columnCount: z.number() }).optional(),
        })
        .optional(),
      data: z
        .array(
          z.object({
            rowData: z.array(z.object({ values: z.array(cellSchema).optional() })).optional(),
          }),
        )
        .optional(),
    }),
  ),
});

function toCell(cell: z.infer<typeof cellSchema> | undefined): RawCell {
  if (!cell) return EMPTY_CELL;
  const links = [
    cell.hyperlink,
    ...(cell.textFormatRuns ?? []).map((run) => run.format?.link?.uri),
    ...(cell.chipRuns ?? []).map((run) => run.chip?.richLinkProperties?.uri),
  ].filter((uri): uri is string => Boolean(uri));
  return {
    text: cell.formattedValue ?? "",
    number: cell.effectiveValue?.numberValue ?? null,
    note: cell.note ?? "",
    people: (cell.chipRuns ?? [])
      .map((run) => run.chip?.personProperties?.email)
      .filter((email): email is string => Boolean(email)),
    links: [...new Set(links)],
  };
}

function columnLetter(count: number): string {
  let letters = "";
  for (let n = count; n > 0; n = Math.floor((n - 1) / 26))
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return letters;
}

export function createGoogleSheetsSource(
  options: GoogleHttpOptions & {
    spreadsheetId: string;
    sheetTitle: string;
    pageRows?: number;
    maxRows?: number;
  },
): ArchiveSheetSource {
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(options.spreadsheetId)}`;
  const pageRows = options.pageRows ?? 500;
  const maxRows = options.maxRows ?? 20_000;

  async function get(query: URLSearchParams, signal?: AbortSignal) {
    const parsed = spreadsheetSchema.safeParse(
      await googleJson(options, `${base}?${query}`, { signal }),
    );
    if (!parsed.success) throw new ArchiveError("INVALID_RESPONSE");
    return parsed.data.sheets;
  }

  return {
    async readRows(signal) {
      const sheets = await get(
        new URLSearchParams({ fields: "sheets(properties(title,gridProperties))" }),
        signal,
      );
      const grid = sheets.find((sheet) => sheet.properties?.title === options.sheetTitle)
        ?.properties?.gridProperties;
      if (!grid) throw new ArchiveError("SCHEMA_MISMATCH");
      if (grid.rowCount > maxRows || grid.columnCount > 200)
        throw new ArchiveError("LIMIT_EXCEEDED");

      const title = `'${options.sheetTitle.replaceAll("'", "''")}'`;
      const lastColumn = columnLetter(grid.columnCount);
      let columns: [ArchiveColumn, number][] | undefined;
      const rows: RawArchiveRow[] = [];
      for (let start = 1; start <= grid.rowCount; start += pageRows) {
        const end = Math.min(start + pageRows - 1, grid.rowCount);
        const page = await get(
          new URLSearchParams({
            ranges: `${title}!A${start}:${lastColumn}${end}`,
            fields:
              "sheets(data(rowData(values(formattedValue,effectiveValue,note,hyperlink,textFormatRuns,chipRuns))))",
          }),
          signal,
        );
        const rowData = page[0]?.data?.[0]?.rowData ?? [];
        rowData.forEach((row, index) => {
          const values = row.values ?? [];
          if (!columns) {
            if (start !== 1 || index !== 0) return;
            const header = values.map((cell) => (cell.formattedValue ?? "").trim());
            columns = Object.entries(ARCHIVE_COLUMNS).map(([key, label]) => {
              const at = header.indexOf(label);
              if (at < 0 || header.lastIndexOf(label) !== at)
                throw new ArchiveError("SCHEMA_MISMATCH");
              return [key as ArchiveColumn, at];
            });
            return;
          }
          rows.push({
            rowNumber: start + index,
            cells: Object.fromEntries(
              columns.map(([key, at]) => [key, toCell(values[at])]),
            ) as Record<ArchiveColumn, RawCell>,
          });
        });
        if (!columns) throw new ArchiveError("SCHEMA_MISMATCH");
      }
      return rows;
    },
  };
}
