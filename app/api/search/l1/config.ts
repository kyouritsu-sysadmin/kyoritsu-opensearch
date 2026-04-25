// Preprocessing pipeline utilities for document ingestion.
// Modules: HEAD validator, file downloader, metadata generator,
// document analyzer (first 5 pages), markdown text extractor.
//
// Optional runtime deps for full document analysis:
//   npm i pdf-parse mammoth xlsx
// Code degrades gracefully when they are not installed.

import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile, stat } from "node:fs/promises";
import path from "node:path";

// ───────────────────────────── Types ─────────────────────────────

export type SupportedFileType =
    | "pdf"
    | "docx"
    | "doc"
    | "xlsx"
    | "xls"
    | "md"
    | "txt"
    | "unknown";

export interface FileMetadata {
    id: string;
    originalUrl: string;
    localPath: string;
    fileName: string;
    fileType: SupportedFileType;
    mimeType: string;
    fileSize: number;
    downloadedAt: string; // ISO-8601
    sha256: string;
}

export interface HeadCheckResult {
    url: string;
    ok: boolean;
    status: number;
    contentType: string | null;
    contentLength: number | null;
    isDocument: boolean;   // not HTML, looks like downloadable doc
    isRelevant: boolean;   // passes keyword relevance check
    reason?: string;
}

export interface DocumentAnalysis {
    url: string;
    localPath: string;
    fileType: SupportedFileType;
    extractedText: string;
    pagesExtracted: number;
    classification: DocumentClass;
    classificationScore: number;
}

export type DocumentClass =
    | "tender"        // 入札
    | "announcement"  // 公告・告示
    | "report"        // 報告書
    | "notice"        // 通知
    | "unknown";

// ───────────────────── Constants / Config ───────────────────────

export const DOWNLOAD_DIR = path.resolve(process.cwd(), "downloads");

const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_BYTES = 50 * 1024 * 1024; // 50 MB cap per file

const MIME_TO_TYPE: Record<string, SupportedFileType> = {
    "application/pdf": "pdf",
    "application/msword": "doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/vnd.ms-excel": "xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "text/markdown": "md",
    "text/plain": "txt",
};

const EXT_TO_TYPE: Record<string, SupportedFileType> = {
    ".pdf": "pdf",
    ".doc": "doc",
    ".docx": "docx",
    ".xls": "xls",
    ".xlsx": "xlsx",
    ".md": "md",
    ".markdown": "md",
    ".txt": "txt",
};

// Japanese + English keywords for lightweight relevance scoring.
const RELEVANCE_KEYWORDS = [
    "入札", "公告", "告示", "調達", "公示", "仕様書", "落札", "契約", "道路", "高速道路", "トンネル", "照明", "電気関連", "電気",
    "tender", "bid", "procurement", "notice", "announcement", "rfp", "rfq",
];

// ─────────────────── 1. HEAD Request Validator ──────────────────

/**
 * Sends a HEAD request to each URL and filters for relevant document links.
 * Lightweight: no body fetched. Falls back to GET with Range if HEAD blocked.
 */
export async function validateUrlsWithHead(
    urls: string[],
    opts: { timeoutMs?: number; concurrency?: number } = {}
): Promise<HeadCheckResult[]> {
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const concurrency = opts.concurrency ?? 8;

    const results: HeadCheckResult[] = [];
    let i = 0;

    // Simple N-at-a-time worker pool.
    async function worker() {
        while (i < urls.length) {
            const idx = i++;
            results[idx] = await headCheckOne(urls[idx], timeoutMs);
        }
    }
    await Promise.all(Array.from({ length: concurrency }, worker));
    return results;
}

async function headCheckOne(url: string, timeoutMs: number): Promise<HeadCheckResult> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        let res = await fetch(url, { method: "HEAD", signal: ctrl.signal, redirect: "follow" });

        // Some servers reject HEAD — retry with ranged GET for headers only.
        if (res.status === 405 || res.status === 501) {
            res = await fetch(url, {
                method: "GET",
                headers: { Range: "bytes=0-0" },
                signal: ctrl.signal,
                redirect: "follow",
            });
        }

        const contentType = res.headers.get("content-type");
        const lenRaw = res.headers.get("content-length");
        const contentLength = lenRaw ? parseInt(lenRaw, 10) : null;

        const isDocument = looksLikeDocument(url, contentType);
        const isRelevant = isDocument && checkRelevance(url, contentType);

        return {
            url,
            ok: res.ok,
            status: res.status,
            contentType,
            contentLength,
            isDocument,
            isRelevant,
        };
    } catch (err) {
        return {
            url,
            ok: false,
            status: 0,
            contentType: null,
            contentLength: null,
            isDocument: false,
            isRelevant: false,
            reason: err instanceof Error ? err.message : "unknown error",
        };
    } finally {
        clearTimeout(timer);
    }
}

/** Excludes HTML; accepts anything that parses to a known doc type. */
function looksLikeDocument(url: string, contentType: string | null): boolean {
    if (contentType) {
        const ct = contentType.toLowerCase();
        if (ct.includes("text/html") || ct.includes("application/xhtml")) return false;
        const mime = ct.split(";")[0].trim();
        if (MIME_TO_TYPE[mime]) return true;
    }
    const ext = path.extname(new URL(url).pathname).toLowerCase();
    return Boolean(EXT_TO_TYPE[ext]);
}

function checkRelevance(url: string, contentType: string | null): boolean {
    const hay = `${url} ${contentType ?? ""}`.toLowerCase();
    return RELEVANCE_KEYWORDS.some(k => hay.includes(k.toLowerCase()));
}

/** Convenience: keep only URLs that passed both document + relevance checks. */
export function filterRelevantUrls(results: HeadCheckResult[]): string[] {
    return results.filter(r => r.ok && r.isDocument && r.isRelevant).map(r => r.url);
}

// ──────────────────── 2. File Downloader ────────────────────────

/**
 * Downloads a single file to `destDir` (defaults to DOWNLOAD_DIR) with a
 * unique, safe name. Rejects HTML pages and oversized payloads.
 */
export async function downloadFile(
    url: string,
    opts: { timeoutMs?: number; maxBytes?: number; destDir?: string } = {}
): Promise<FileMetadata> {
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxBytes = opts.maxBytes ?? MAX_BYTES;
    const destDir = opts.destDir ?? DOWNLOAD_DIR;

    await mkdir(destDir, { recursive: true });

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);

    try {
        const res = await fetch(url, { signal: ctrl.signal, redirect: "follow" });
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);

        const contentType = (res.headers.get("content-type") ?? "").split(";")[0].trim();
        if (contentType.includes("text/html")) {
            throw new Error(`Refusing to download HTML page: ${url}`);
        }

        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.byteLength > maxBytes) {
            throw new Error(`File exceeds maxBytes (${buf.byteLength} > ${maxBytes})`);
        }

        const fileType = detectFileType(url, contentType);
        if (fileType === "unknown") {
            throw new Error(`Unsupported file type for ${url} (mime=${contentType})`);
        }

        const fileName = buildUniqueFileName(url, fileType);
        const localPath = path.join(destDir, fileName);
        await writeFile(localPath, buf);

        return buildMetadata({
            url,
            localPath,
            fileName,
            fileType,
            mimeType: contentType || MIME_TO_TYPE_REVERSE[fileType] || "application/octet-stream",
            buffer: buf,
        });
    } finally {
        clearTimeout(timer);
    }
}

/** Download many URLs sequentially into `destDir`; errors are captured per-URL. */
export async function downloadMany(
    urls: string[],
    opts: { destDir?: string } = {}
): Promise<{ succeeded: FileMetadata[]; failed: { url: string; error: string }[] }> {
    const succeeded: FileMetadata[] = [];
    const failed: { url: string; error: string }[] = [];
    for (const u of urls) {
        try {
            succeeded.push(await downloadFile(u, { destDir: opts.destDir }));
        } catch (e) {
            failed.push({ url: u, error: e instanceof Error ? e.message : String(e) });
        }
    }
    return { succeeded, failed };
}

function detectFileType(url: string, contentType: string): SupportedFileType {
    const mime = contentType.toLowerCase();
    if (MIME_TO_TYPE[mime]) return MIME_TO_TYPE[mime];
    const ext = path.extname(new URL(url).pathname).toLowerCase();
    return EXT_TO_TYPE[ext] ?? "unknown";
}

const MIME_TO_TYPE_REVERSE: Partial<Record<SupportedFileType, string>> = {
    pdf: "application/pdf",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    md: "text/markdown",
    txt: "text/plain",
};

/** Unique, filesystem-safe name: <slug>-<shortid>.<ext> */
function buildUniqueFileName(url: string, type: SupportedFileType): string {
    const raw = path.basename(new URL(url).pathname) || "file";
    const base = raw.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_\-]+/g, "_").slice(0, 60) || "file";
    return `${base}-${randomUUID().slice(0, 8)}.${type}`;
}

// ───────────────────── 3. Metadata Generator ────────────────────

interface BuildMetaArgs {
    url: string;
    localPath: string;
    fileName: string;
    fileType: SupportedFileType;
    mimeType: string;
    buffer: Buffer;
}

/** Builds the JSON metadata object for a freshly downloaded file. */
export function buildMetadata(args: BuildMetaArgs): FileMetadata {
    return {
        id: randomUUID(),
        originalUrl: args.url,
        localPath: args.localPath,
        fileName: args.fileName,
        fileType: args.fileType,
        mimeType: args.mimeType,
        fileSize: args.buffer.byteLength,
        downloadedAt: new Date().toISOString(),
        sha256: createHash("sha256").update(args.buffer).digest("hex"),
    };
}

/** Refreshes metadata from an already-downloaded file on disk. */
export async function metadataFromPath(localPath: string, originalUrl: string): Promise<FileMetadata> {
    const s = await stat(localPath);
    const ext = path.extname(localPath).toLowerCase();
    const fileType = EXT_TO_TYPE[ext] ?? "unknown";
    return {
        id: randomUUID(),
        originalUrl,
        localPath,
        fileName: path.basename(localPath),
        fileType,
        mimeType: MIME_TO_TYPE_REVERSE[fileType] ?? "application/octet-stream",
        fileSize: s.size,
        downloadedAt: s.mtime.toISOString(),
        sha256: "",
    };
}

// ────────────────── 4. Document Analyzer (1st 5 pages) ──────────

/**
 * Extracts text from the first ~5 pages of a document and runs a
 * heuristic classification. Dynamically imports parsers so the rest
 * of the pipeline stays usable even if they are not installed.
 */
export async function analyzeDocument(meta: FileMetadata): Promise<DocumentAnalysis> {
    const { localPath, fileType, originalUrl } = meta;
    let extractedText = "";
    let pagesExtracted = 0;

    try {
        if (fileType === "pdf") {
            const { text, pages } = await extractPdfFirstPages(localPath, 5);
            extractedText = text;
            pagesExtracted = pages;
        } else if (fileType === "docx") {
            extractedText = await extractDocxText(localPath);
            pagesExtracted = estimatePages(extractedText);
        } else if (fileType === "xlsx" || fileType === "xls") {
            extractedText = await extractSpreadsheetText(localPath, 5);
            pagesExtracted = 5;
        } else if (fileType === "md" || fileType === "txt") {
            const { readFile } = await import("node:fs/promises");
            const raw = await readFile(localPath, "utf8");
            extractedText = fileType === "md" ? extractMarkdownText(raw) : raw;
            pagesExtracted = estimatePages(extractedText);
        }
    } catch (e) {
        // Leave extractedText empty; classification still runs on filename/URL.
        console.warn(`analyzeDocument: extraction failed for ${localPath}:`, e);
    }

    const sample = extractedText.slice(0, 4000);
    const { label, score } = classifyDocument(`${sample}\n${originalUrl}`);

    return {
        url: originalUrl,
        localPath,
        fileType,
        extractedText: sample,
        pagesExtracted,
        classification: label,
        classificationScore: score,
    };
}

/**
 * Dynamic import for optional parsers. The indirection hides the module
 * specifier from the TS resolver so missing packages don't break the build.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function loadOptional(name: string): Promise<any | null> {
    try {
        const spec = name;
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        return await (new Function("s", "return import(s)"))(spec);
    } catch {
        return null;
    }
}

async function extractPdfFirstPages(
    localPath: string,
    maxPages: number
): Promise<{ text: string; pages: number }> {
    // pdf-parse returns full text; we cap by page count via its `max` option.
    const mod = await loadOptional("pdf-parse");
    if (!mod) return { text: "", pages: 0 };
    const { readFile } = await import("node:fs/promises");
    const buf = await readFile(localPath);
    const fn = (mod.default ?? mod) as (b: Buffer, o?: { max?: number }) => Promise<{ text?: string; numpages?: number }>;
    const parsed = await fn(buf, { max: maxPages });
    return { text: String(parsed.text ?? ""), pages: Math.min(parsed.numpages ?? 0, maxPages) };
}

async function extractDocxText(localPath: string): Promise<string> {
    // mammoth has no native page concept — we extract all and cap downstream.
    const mod = await loadOptional("mammoth");
    if (!mod) return "";
    const api = mod.default ?? mod;
    const result = await api.extractRawText({ path: localPath });
    return String(result.value ?? "");
}

async function extractSpreadsheetText(localPath: string, maxSheets: number): Promise<string> {
    const mod = await loadOptional("xlsx");
    if (!mod) return "";
    const api = mod.default ?? mod;
    const wb = api.readFile(localPath);
    const sheets: string[] = wb.SheetNames.slice(0, maxSheets);
    return sheets
        .map((name: string) => `# ${name}\n${api.utils.sheet_to_csv(wb.Sheets[name])}`)
        .join("\n\n");
}

/** Rough page estimate from plain text. */
function estimatePages(text: string, charsPerPage = 1800): number {
    if (!text) return 0;
    return Math.min(5, Math.max(1, Math.ceil(text.length / charsPerPage)));
}

/** Keyword-scored classifier. Highest-scoring label wins; ties → "unknown". */
export function classifyDocument(text: string): { label: DocumentClass; score: number } {
    const hay = text.toLowerCase();
    const buckets: Record<DocumentClass, string[]> = {
        tender: ["入札", "落札", "開札", "見積", "tender", "bid", "rfp", "rfq"],
        announcement: ["公告", "告示", "公示", "announcement", "notice of"],
        report: ["報告書", "レポート", "結果報告", "report"],
        notice: ["通知", "お知らせ", "notification"],
        unknown: [],
    };

    let best: DocumentClass = "unknown";
    let bestScore = 0;
    for (const [label, words] of Object.entries(buckets) as [DocumentClass, string[]][]) {
        const score = words.reduce((n, w) => n + (hay.includes(w.toLowerCase()) ? 1 : 0), 0);
        if (score > bestScore) {
            best = label;
            bestScore = score;
        }
    }
    return { label: best, score: bestScore };
}

// ─────────────────── 5. Markdown Text Extractor ─────────────────

/**
 * Strips markdown syntax to clean plain text while keeping paragraph
 * and heading structure. Zero-dependency: regex-based.
 */
export function extractMarkdownText(md: string): string {
    if (!md) return "";

    return md
        // Normalize line endings
        .replace(/\r\n?/g, "\n")

        // Remove fenced code blocks
        .replace(/`{3,}[\s\S]*?`{3,}/g, "")

        // Remove images, links → keep text only
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")

        // Remove raw URLs
        .replace(/https?:\/\/\S+/g, "")

        // Remove HTML tags
        .replace(/<[^>]+>/g, "")

        // Unescape markdown punctuation (fixes \-\-\-)
        .replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, "$1")

        // Strip markdown symbols (headings, bold, italic, blockquotes, lists, strikethrough)
        .replace(/^#{1,6}\s+/gm, "")
        .replace(/(\*{1,3}|_{1,3})(.*?)\1/g, "$2")
        .replace(/~~(.*?)~~/g, "$1")
        .replace(/^\s*[-*+>]\s+/gm, "")
        .replace(/^\s*\d+\.\s+/gm, "")

        // Clean up blank lines and trailing spaces
        .replace(/\n{3,}/g, "\n\n")
        .split("\n").map(l => l.trimEnd()).join("\n")
        .trim();
}
