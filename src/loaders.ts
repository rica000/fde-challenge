import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { readSheet } from "read-excel-file/node";
import { extractText, getDocumentProxy } from "unpdf";

export interface LoadedTextRfq {
  kind: "text";
  rfqId: string;
  filePath: string;
  format: "txt" | "pdf" | "xlsx";
  text: string;
}

export interface LoadedImageRfq {
  kind: "image";
  rfqId: string;
  filePath: string;
  format: "png";
  mimeType: string;
  byteLength: number;
  marker: string;
}

export type LoadedRfq = LoadedTextRfq | LoadedImageRfq;

function getRfqId(filePath: string): string {
  return basename(filePath, extname(filePath));
}

export async function loadTextRfq(filePath: string): Promise<LoadedTextRfq> {
  const text = await readFile(filePath, "utf8");
  return {
    kind: "text",
    rfqId: getRfqId(filePath),
    filePath,
    format: "txt",
    text: text.trim(),
  };
}

export async function loadPdfRfq(filePath: string): Promise<LoadedTextRfq> {
  const bytes = await readFile(filePath);
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: true });
  return {
    kind: "text",
    rfqId: getRfqId(filePath),
    filePath,
    format: "pdf",
    text: text.trim(),
  };
}

export async function loadXlsxRfq(filePath: string): Promise<LoadedTextRfq> {
  const rows = await readSheet(filePath);
  const text = rows
    .map((row) =>
      row
        .map((cell) => {
          if (cell === null || cell === undefined) return "";
          if (cell instanceof Date) return cell.toISOString().slice(0, 10);
          return String(cell);
        })
        .join("\t"),
    )
    .filter((line) => line.trim().length > 0)
    .join("\n");

  return {
    kind: "text",
    rfqId: getRfqId(filePath),
    filePath,
    format: "xlsx",
    text,
  };
}

export async function loadImageRfq(filePath: string): Promise<LoadedImageRfq> {
  const info = await stat(filePath);
  const mimeType = "image/png";
  const fileName = basename(filePath);
  return {
    kind: "image",
    rfqId: getRfqId(filePath),
    filePath,
    format: "png",
    mimeType,
    byteLength: info.size,
    marker: `[IMAGE: ${fileName} (${mimeType}, ${info.size} bytes)]`,
  };
}

export async function loadRfq(filePath: string): Promise<LoadedRfq> {
  const ext = extname(filePath).toLowerCase();
  switch (ext) {
    case ".txt":
      return loadTextRfq(filePath);
    case ".pdf":
      return loadPdfRfq(filePath);
    case ".xlsx":
      return loadXlsxRfq(filePath);
    case ".png":
      return loadImageRfq(filePath);
    default:
      throw new Error(`Unsupported RFQ file type: ${ext || "(none)"} (${filePath})`);
  }
}
