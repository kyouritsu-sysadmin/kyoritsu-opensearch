import { InferenceClient } from "@huggingface/inference";
import Anthropic from "@anthropic-ai/sdk";
import { PDFParse } from "pdf-parse";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { DOWNLOAD_DIR, extractMarkdownText } from "../l1/config.ts";

export const COMPANY_PROFILE = `[
# Kyoritsu Densho – Agent Brief

## 1. Business Scope

Manufactures and supplies outdoor & industrial LED lighting + infrastructure systems:
Lighting: Floodlights, streetlights, tunnel lights, stadium lights, high-bay, canopy, solar lights
Infrastructure: Highway/expressway lighting, airport & port lighting
Displays: LED scoreboards, large digital signage
Specialized: Plant factory lighting, disaster-prevention lighting, emergency power systems
Custom: Poles, landscape lighting, architectural lighting

## 2. Target Project Types

Focus on large-scale and public/private infrastructure projects:
Roads, highways, tunnels, bridges
Airports, train stations, ports
Sports facilities (stadiums, arenas, school grounds)
Factories, warehouses, industrial plants
Commercial facilities (malls, parking, gas stations)
Public infrastructure (parks, evacuation centers, disaster-prevention systems)
Municipal & prefectural development projects

## 3. Target Customers
General contractors / EPC companies
Government & municipal bodies
Infrastructure developers
Facility operators (airports, stadiums, factories)

## 4. Data Requirements (CRITICAL)

Agents must collect high-relevance project data with:
📍 Prefecture-level filtering (Japan)
🏗️ Project type (construction / infrastructure / public works)
🕒 Latest update / modified date (freshness priority)
📄 Tender / announcement / planning stage info
🏢 Contractor / developer details (if available)

## 5. High-Value Data Sources (Search Targets)
Government & Public Procurement
MLIT (Ministry of Land, Infrastructure, Transport and Tourism)
Prefectural government tender portals
City/municipality websites (公共工事 / 入札情報)
Construction & Industry Platforms
Nikkei Construction
Kensetsu News (建設ニュース)
Construction bidding portals (入札情報サービス)
Newspapers & Media
Regional newspapers (prefecture-specific)
Infrastructure/project announcement articles
Private / Aggregated Sources
General contractor websites (project news / press releases)
Real estate & development portals
Industry reports / project tracking sites
]`;

// ───────────────────────── Tunables ──────────────────────────────

const MODEL = "google/gemma-3-27b-it";
const ANTHROPIC_FALLBACK_MODEL = "claude-sonnet-4-6";
const LLM_TIMEOUT_MS = 30_000;
const CHUNK_SIZE = 4000;
const CHUNK_OVERLAP = 400;
const DIRECT_EXTRACTION_CHAR_LIMIT = 12_000;
const MAP_CONCURRENCY = 3;
const MIN_USABLE_TEXT_LEN = 200;
const PROCESSED_DIR = path.resolve(DOWNLOAD_DIR, "..", "processed");

// Pre-LLM short-circuit: if none of these appear in the first 5 pages and the
// filename gives no hint, the document can't plausibly be a relevant tender.
const PRE_FILTER_KEYWORDS = [
    "入札", "公告", "告示", "調達", "公示", "仕様書", "落札", "契約",
    "工事", "電気", "電気工事", "照明", "道路", "トンネル", "橋梁",
    "tender", "bid", "procurement", "rfp", "rfq",
];

// ──────────────────────── LLM client ─────────────────────────────

let _hfClient: InferenceClient | null = null;
function getHfClient(): InferenceClient | null {
    if (_hfClient) return _hfClient;
    if (!process.env.HF_TOKEN) return null;
    // Initialize with environment variable for security
    _hfClient = new InferenceClient(process.env.HF_TOKEN);
    return _hfClient;
}

let _anthropic: Anthropic | null = null;
function getAnthropic(): Anthropic | null {
    if (_anthropic) return _anthropic;
    if (!process.env.ANTHROPIC_API_KEY) return null;
    _anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    return _anthropic;
}

interface CallChatArgs {
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
    max_tokens: number;
}

async function callHuggingFace(args: CallChatArgs, attempt = 0): Promise<string> {
    const client = getHfClient();
    if (!client) throw new Error("HF_TOKEN is not set");
    const signal = AbortSignal.timeout(LLM_TIMEOUT_MS);
    try {
        const res = await client.chatCompletion({
            model: MODEL,
            messages: args.messages,
            max_tokens: args.max_tokens,
            signal,
        });
        return res.choices?.[0]?.message?.content?.trim() ?? "";
    } catch (e: any) {
        const status = e?.httpResponse?.status ?? e?.status;
        const retriable = status === 429 || (typeof status === "number" && status >= 500);
        if (retriable && attempt === 0) {
            await new Promise(r => setTimeout(r, 1200));
            return callHuggingFace(args, 1);
        }
        throw e;
    }
}

async function callAnthropic(args: CallChatArgs): Promise<string> {
    const client = getAnthropic();
    if (!client) throw new Error("ANTHROPIC_API_KEY is not set");

    // Anthropic splits system prompts out of the messages array.
    const system = args.messages
        .filter(m => m.role === "system")
        .map(m => m.content)
        .join("\n\n");
    const messages = args.messages
        .filter(m => m.role !== "system")
        .map(m => ({ role: m.role as "user" | "assistant", content: m.content }));

    const signal = AbortSignal.timeout(LLM_TIMEOUT_MS);
    const res = await client.messages.create(
        {
            model: ANTHROPIC_FALLBACK_MODEL,
            max_tokens: args.max_tokens,
            system: system || undefined,
            messages,
        },
        { signal },
    );

    const text = res.content
        .map(block => (block.type === "text" ? block.text : ""))
        .join("")
        .trim();
    return text;
}

async function callChat(args: CallChatArgs): Promise<string> {
    try {
        return await callHuggingFace(args);
    } catch (hfErr) {
        if (!process.env.ANTHROPIC_API_KEY) {
            // No fallback available — surface the original HF error.
            throw hfErr;
        }
        console.error("[preprocess] HF call failed, falling back to Anthropic:", hfErr);
        return callAnthropic(args);
    }
}

// ──────────────────────── PDF helpers ────────────────────────────

interface PdfText {
    text: string;
    totalPages: number;
}

async function getFirstNPagesText(pdfBuffer: Buffer, n: number): Promise<PdfText> {
    const parser = new PDFParse({ data: new Uint8Array(pdfBuffer) });
    try {
        const res = await parser.getText({ first: n });
        return { text: res.text ?? "", totalPages: res.total ?? res.pages?.length ?? 0 };
    } finally {
        await parser.destroy().catch(() => { });
    }
}

async function getFullText(pdfBuffer: Buffer): Promise<string> {
    const parser = new PDFParse({ data: new Uint8Array(pdfBuffer) });
    try {
        const res = await parser.getText();
        return res.text ?? "";
    } finally {
        await parser.destroy().catch(() => { });
    }
}

// Cheap local pre-filter: avoid an LLM call on obviously irrelevant docs.
function hasPreFilterHit(text: string): boolean {
    if (!text) return false;
    const hay = text.toLowerCase();
    return PRE_FILTER_KEYWORDS.some(k => hay.includes(k.toLowerCase()));
}

// ────────────────────── LLM-backed stages ───────────────────────

async function isRelevant(firstPagesText: string, projectType: string): Promise<boolean> {
    const systemPrompt = `
You are an AI analyst evaluating Japanese construction and infrastructure documents for Kyoritsu Densho.
Decide if the snippet relates to: ${projectType}.

Kyoritsu Densho focus:
- Outdoor & industrial LED lighting (floodlights, streetlights, tunnel/stadium lighting)
- Infrastructure lighting systems (highway, airport, port, disaster-prevention)
- Public works tenders, construction plans, facility upgrades

Respond with ONLY "YES" or "NO".
    `.trim();

    const safeText = firstPagesText.substring(0, 5000);
    const userPrompt = `Required project type: ${projectType}\n\nDocument text (first pages):\n${safeText}`;

    try {
        const response = await callChat({
            messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: userPrompt },
            ],
            max_tokens: 4,
        });
        return response.trim().toUpperCase().startsWith("Y");
    } catch (e) {
        console.error("[preprocess] relevance check failed:", e);
        return false;
    }
}

const EXTRACTION_HEADER_SPEC = `
Prefix your output with a YAML front-matter block. No prose before it.

---
project_type: <電気工事 | 土木工事 | 建築工事 | 照明工事 | その他>
is_electric_work: <true|false>
prefecture: <都道府県名 or unknown>
confidence: <0.0–1.0>
---

Then a Japanese Markdown body with: 案件名, 所在地, 発注者, 入札/契約日程, 照明・電気設備要件.
Do not include introductory fluff.
`.trim();

async function directExtract(markdown: string): Promise<string | null> {
    const systemPrompt = `
You are an expert data extractor for Japanese construction tender documents.
${EXTRACTION_HEADER_SPEC}
    `.trim();
    try {
        return await callChat({
            messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: `Document Content:\n${markdown.substring(0, 15_000)}` },
            ],
            max_tokens: 1024,
        }) || null;
    } catch (e) {
        console.error("[preprocess] direct extraction failed:", e);
        return null;
    }
}

async function mapReduceExtract(markdown: string): Promise<string | null> {
    const chunks = chunkMarkdown(markdown, CHUNK_SIZE, CHUNK_OVERLAP);

    const mapSystemPrompt = `
Summarize the construction/lighting/electrical details from this chunk in Japanese.
If nothing relevant, output exactly: NO_RELEVANT_INFO
    `.trim();

    const mapped: string[] = [];
    for (let i = 0; i < chunks.length; i += MAP_CONCURRENCY) {
        const batch = chunks.slice(i, i + MAP_CONCURRENCY).map(async chunk => {
            try {
                return await callChat({
                    messages: [
                        { role: "system", content: mapSystemPrompt },
                        { role: "user", content: `Chunk:\n${chunk}` },
                    ],
                    max_tokens: 512,
                });
            } catch (e) {
                console.error("[preprocess] map step failed on chunk:", e);
                return "";
            }
        });
        mapped.push(...await Promise.all(batch));
    }

    const validSummaries = mapped.filter(s => s && !s.includes("NO_RELEVANT_INFO") && s.length > 5);
    if (validSummaries.length === 0) return null;

    const reduceSystemPrompt = `
Combine these Japanese chunk summaries into one comprehensive project report for Kyoritsu Densho.
${EXTRACTION_HEADER_SPEC}
    `.trim();

    try {
        const reduced = await callChat({
            messages: [
                { role: "system", content: reduceSystemPrompt },
                { role: "user", content: `Chunk Summaries:\n${validSummaries.join("\n\n---\n\n")}` },
            ],
            max_tokens: 1024,
        });
        return reduced || fallbackFromSummaries(validSummaries);
    } catch (e) {
        console.error("[preprocess] reduce step failed, returning joined summaries:", e);
        return fallbackFromSummaries(validSummaries);
    }
}

function fallbackFromSummaries(summaries: string[]): string {
    // Reduce failed — emit a minimal header so downstream filters still work,
    // with is_electric_work=false so the doc isn't silently counted as relevant.
    const header = [
        "---",
        "project_type: その他",
        "is_electric_work: false",
        "prefecture: unknown",
        "confidence: 0.0",
        "reduce_failed: true",
        "---",
        "",
    ].join("\n");
    return header + summaries.join("\n\n---\n\n");
}

// ─────────────────────── Chunker ─────────────────────────────────

function chunkMarkdown(text: string, chunkSize: number, chunkOverlap: number): string[] {
    const step = Math.max(1, chunkSize - chunkOverlap);
    const chunks: string[] = [];
    for (let pos = 0; pos < text.length; pos += step) {
        chunks.push(text.substring(pos, Math.min(pos + chunkSize, text.length)));
        if (pos + chunkSize >= text.length) break;
    }
    return chunks;
}

// ─────────────────── Content-addressed cache ─────────────────────

async function readCached(sha256: string): Promise<string | null> {
    try {
        return await fs.readFile(path.join(PROCESSED_DIR, `${sha256}.md`), "utf8");
    } catch {
        return null;
    }
}

async function writeCached(sha256: string, content: string): Promise<void> {
    try {
        await fs.mkdir(PROCESSED_DIR, { recursive: true });
        await fs.writeFile(path.join(PROCESSED_DIR, `${sha256}.md`), content, "utf8");
    } catch (e) {
        console.error("[preprocess] cache write failed:", e);
    }
}

// ─────────────────── File-type text extraction ───────────────────

const SUPPORTED_EXTS = new Set([".pdf", ".docx", ".doc", ".xlsx", ".xls", ".md", ".markdown", ".txt"]);

interface ExtractedText {
    preview: string; // first-pages / first-sheets snippet for cheap relevance gate
    full: string;    // full body for extraction
}

async function extractTextByType(filePath: string): Promise<ExtractedText | null> {
    const ext = path.extname(filePath).toLowerCase();
    if (!SUPPORTED_EXTS.has(ext)) return null;

    if (ext === ".pdf") {
        const buf = await fs.readFile(filePath);
        const first = await getFirstNPagesText(buf, 5);
        const full = await getFullText(buf);
        return { preview: first.text, full };
    }

    if (ext === ".docx" || ext === ".doc") {
        const mod = await loadOptional("mammoth");
        if (!mod) return null;
        const api = mod.default ?? mod;
        const res = await api.extractRawText({ path: filePath });
        const full = String(res.value ?? "");
        return { preview: full.slice(0, 8000), full };
    }

    if (ext === ".xlsx" || ext === ".xls") {
        const mod = await loadOptional("xlsx");
        if (!mod) return null;
        const api = mod.default ?? mod;
        const wb = api.readFile(filePath);
        const allSheets: string[] = wb.SheetNames;
        const body = allSheets
            .map((n: string) => `# ${n}\n${api.utils.sheet_to_csv(wb.Sheets[n])}`)
            .join("\n\n");
        const previewSheets = allSheets.slice(0, 3)
            .map((n: string) => `# ${n}\n${api.utils.sheet_to_csv(wb.Sheets[n])}`)
            .join("\n\n");
        return { preview: previewSheets.slice(0, 8000), full: body };
    }

    // md / txt
    const raw = await fs.readFile(filePath, "utf8");
    const full = ext === ".txt" ? raw : extractMarkdownText(raw);
    return { preview: full.slice(0, 8000), full };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function loadOptional(name: string): Promise<any | null> {
    try {
        return await (new Function("s", "return import(s)"))(name);
    } catch {
        return null;
    }
}

async function sha256OfFile(filePath: string): Promise<string> {
    const buf = await fs.readFile(filePath);
    return createHash("sha256").update(buf).digest("hex");
}

async function walkFiles(root: string): Promise<string[]> {
    const out: string[] = [];
    async function recur(dir: string) {
        const entries = await fs.readdir(dir, { withFileTypes: true });
        for (const e of entries) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) await recur(p);
            else if (e.isFile() && SUPPORTED_EXTS.has(path.extname(e.name).toLowerCase())) {
                out.push(p);
            }
        }
    }
    await recur(root);
    return out;
}

// ──────────────────────── Public API ─────────────────────────────

export interface ProcessOptions {
    projectType?: string;
}

export interface ProcessedFile {
    filePath: string;
    result: string | null;
    skippedReason?: "unsupported" | "too-short" | "pre-filter" | "not-relevant" | "extract-failed";
}

/** Run the LLM extraction pipeline against already-extracted text. */
async function runPipelineOnText(
    preview: string,
    full: string,
    sourceFilename: string,
    projectType: string,
): Promise<{ result: string | null; skipped?: ProcessedFile["skippedReason"] }> {
    if (preview.length < MIN_USABLE_TEXT_LEN) return { result: null, skipped: "too-short" };

    const filenameHay = sourceFilename.toLowerCase();
    if (!hasPreFilterHit(preview) && !PRE_FILTER_KEYWORDS.some(k => filenameHay.includes(k.toLowerCase()))) {
        return { result: null, skipped: "pre-filter" };
    }

    const relevant = await isRelevant(preview, projectType);
    if (!relevant) return { result: null, skipped: "not-relevant" };

    if (full.length < MIN_USABLE_TEXT_LEN) return { result: null, skipped: "too-short" };

    const result = full.length <= DIRECT_EXTRACTION_CHAR_LIMIT
        ? await directExtract(full)
        : await mapReduceExtract(full);

    return { result, skipped: result ? undefined : "extract-failed" };
}

/**
 * Preprocess a single file. Handles pdf/docx/xlsx/md/txt. Returns null for
 * unsupported types or filtered-out docs.
 */
export async function processFile(
    filePath: string,
    opts: ProcessOptions = {},
): Promise<ProcessedFile> {
    const projectType = opts.projectType ?? "Infrastructure/Lighting/Electric Work (電気工事)";
    const ext = path.extname(filePath).toLowerCase();

    if (!SUPPORTED_EXTS.has(ext)) {
        return { filePath, result: null, skippedReason: "unsupported" };
    }

    const sha = await sha256OfFile(filePath);
    const cached = await readCached(sha);
    if (cached) return { filePath, result: cached };

    const extracted = await extractTextByType(filePath);
    if (!extracted) return { filePath, result: null, skippedReason: "unsupported" };

    const { result, skipped } = await runPipelineOnText(
        extracted.preview,
        extracted.full,
        path.basename(filePath),
        projectType,
    );

    if (result) await writeCached(sha, result);
    return { filePath, result, skippedReason: skipped };
}

/**
 * Preprocess many files. Accepts a list of file paths, a single directory
 * path (walked recursively), or a mix. Defaults to `DOWNLOAD_DIR` if called
 * with no argument.
 */
export async function processFiles(
    inputs: string | string[] = DOWNLOAD_DIR,
    opts: ProcessOptions = {},
): Promise<ProcessedFile[]> {
    const list = Array.isArray(inputs) ? inputs : [inputs];
    const files: string[] = [];
    for (const entry of list) {
        try {
            const st = await fs.stat(entry);
            if (st.isDirectory()) files.push(...await walkFiles(entry));
            else if (st.isFile()) files.push(entry);
        } catch {
            // skip missing paths
        }
    }

    const results: ProcessedFile[] = [];
    for (const f of files) {
        try {
            results.push(await processFile(f, opts));
        } catch (e) {
            console.error(`[preprocess] failed on ${f}:`, e);
            results.push({ filePath: f, result: null, skippedReason: "extract-failed" });
        }
    }
    return results;
}

/** @deprecated Use processFile/processFiles. Kept for back-compat. */
export async function processDocument(
    pdfBuffer: Buffer,
    _domain: string,
    _gp: string,
    opts: ProcessOptions & { sha256?: string; sourceFilename?: string } = {},
): Promise<string | null> {
    const projectType = opts.projectType ?? "Infrastructure/Lighting/Electric Work (電気工事)";
    if (opts.sha256) {
        const cached = await readCached(opts.sha256);
        if (cached) return cached;
    }
    const first = await getFirstNPagesText(pdfBuffer, 5);
    const full = await getFullText(pdfBuffer);
    const { result } = await runPipelineOnText(first.text, full, opts.sourceFilename ?? "", projectType);
    if (result && opts.sha256) await writeCached(opts.sha256, result);
    return result;
}


/// Typical usage: await processFiles() to process everything in downloads/, or await processFiles(["a.pdf", "b.xlsx"]) for an explicit list.


// const res = await processFiles(path.resolve(import.meta.dirname, "../../../../downloads"));

// console.log (res);