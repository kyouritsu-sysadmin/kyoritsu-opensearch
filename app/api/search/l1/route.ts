import { type NextRequest, NextResponse } from "next/server";
import { getJson } from "serpapi";
import { crawlWebPages } from "../f1/action";
import { callLLM } from "../f1/callllm";
import { process_markown } from "../f1/refine";
import { createAndStartJob } from "./jobRunner";



interface OrganicResult {
    position: number;
    title: string;
    link: string;
    date?: string;
    snippet: string;
    snippet_highlighted_words: string[];
    source: string;
    phase: string
}


interface SearchReport {
    query: string;
    locationRequested: string;
    locationUsed: string;
    json_endpoint: string;
    results: OrganicResult[];
}



export async function POST(request: NextRequest) {
    // 1. Input Validation
    let data;
    try {
        data = await request.json();
    } catch (e) {
        return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const { domain, info, gp, source, temporal } = data;

    if (!domain || !info || !gp) {
        return NextResponse.json(
            { error: "Missing required fields: domain, info, or gp" },
            { status: 400 }
        );
    }

    const VALID_TBS = new Set(["qdr:d", "qdr:w", "qdr:m", "qdr:y", ""]);
    const safeTemporal: string = VALID_TBS.has(temporal ?? "") ? (temporal ?? "") : "";

    // Set up Streaming Response
    const stream = new ReadableStream({
        async start(controller) {
            const encoder = new TextEncoder();
            const sendUpdate = (step: string, data: any) => {
                if (closed) return;  // guard: never write after close
                const chunk = JSON.stringify({ step, ...data }) + "\n";
                controller.enqueue(encoder.encode(chunk));
            };

            let closed = false;
            const sendError = (message: string) => {
                if (closed) return;
                const chunk = JSON.stringify({ step: "error", message }) + "\n";
                controller.enqueue(encoder.encode(chunk));
                closed = true;
                controller.close();
            };

            try {
                // Phase 0: Query Generation
                sendUpdate("status", { message: "Generating search queries..." });

                const date = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });

                const systemPrompt = `[
            ### Role
            You are a specialized Search Query Engineer for an Japanese industrial lighting B2B application. Your goal is to transform user-selected variables into 3 distinct, 
            high-intent search queries in Japanese optimized for SerpApi.

            ### Input Variables
            The user will provide:
            - Domain: 
            - Info Type:
            - Geography: 
            - Temporal: 
            - Source: 
            - Date : ${date}

            ### Constraints
            1. Output ONLY 3 search query. No introduction, no explanations.
            2. Language: Use Japanese for technical keywords (e.g., 入札, 公告) and geography.
            3. Format: Space-separated keywords (BCC style) rather than natural language sentences. Do not add or generate "site:" operators in the query. It is restricted. 
            4. Consider the date as a prime factor for the search query.
    ]`;

                const userContent = `
                    Domain: ${domain}
                    Info Type: ${info}
                    Geography: ${gp}
                    Source: ${source || ""}
                    Temporal: ${temporal || ""}
                    `.trim();
                    
                const result  = await callLLM(userContent, systemPrompt, 256);

                // Parse and cap queries to max 3
                const searchQueries = result.split('\n')
                    .map(line => line.trim())
                    .filter(line => line.length > 0)
                    .slice(0, 3); // Query count guard

                if (searchQueries.length === 0) {
                    throw new Error("Failed to generate any valid search queries.");
                }

                sendUpdate("queries_generated", { queries: searchQueries });

                // Phase 1: Search with SerpAPI
                sendUpdate("status", { message: `Executing ${searchQueries.length} Search Queries...` });

                const allSearchReports: SearchReport[] = [];
                const allUrls: string[] = [];

                for (const item of searchQueries) {
                    let serpOutput = await getJson({
                        engine: "google",
                        q: item,
                        api_key: process.env.SERPAPI_API_KEY,
                        google_domain: "google.com",
                        num: 10,
                        start: 0,
                        hl: "ja",
                        gl: "JP",
                        location: `${gp}, Japan`,
                        tbs: safeTemporal || undefined,
                    });

                    const searchParams = serpOutput.search_parameters || {};
                    const searchMetadata = serpOutput.search_metadata || {};
                    const organicResults = serpOutput.organic_results || [];

                    const structuredResults: OrganicResult[] = organicResults.map((res: any) => {
                        if (res.link) {
                            allUrls.push(res.link);
                        }
                        return {
                            position: res.position,
                            title: res.title,
                            link: res.link,
                            date: res.date,
                            snippet: res.snippet,
                            snippet_highlighted_words: res.snippet_highlighted_words || [],
                            source: res.source,
                            phase : '01'
                        };
                    });

                    allSearchReports.push({
                        query: searchParams.q || item,
                        locationRequested: searchParams.location_requested || "",
                        locationUsed: searchParams.location_used || "",
                        json_endpoint: searchMetadata.json_endpoint || "",
                        results: structuredResults
                    });
                }

                const file_urls: string[] = [];
                const web_pages: string[] = [];

                // Deduplicate URLs
                const uniqueUrls = Array.from(new Set(allUrls));

                // Updated Regex to handle query strings and hashes
                const fileRegex = /\.(pdf|xlsx|xls|docx|doc)([\?#]|$)/i;

                for (const url of uniqueUrls) {
                    if (fileRegex.test(url)) {
                        file_urls.push(url);
                    } else {
                        web_pages.push(url);
                    }
                }

                sendUpdate("serp_completed", {
                    reports: allSearchReports,
                    stats: { totalUrls: allUrls.length, pdfs: file_urls.length, webPages: web_pages.length }
                });

                
                // Phase 2a: Web crawl (fast path — stays in stream)
                sendUpdate("status", { message: `Crawling ${web_pages.length} webpages...` });

                const webPageResult = await crawlWebPages(web_pages);
                sendUpdate("crawl_completed", { data: webPageResult });

                const webMarkdow: string[] = [];
                if (webPageResult && typeof webPageResult !== "string") {
                    webMarkdow.push(...webPageResult.markdownList);
                }

                // Phase 2b: Markdown summary (fast path — stays in stream)
                const markdown_summary = await process_markown(webMarkdow);
                sendUpdate("markdown_summary", { data: markdown_summary });

                // Phase 2c: Filter file URLs by recency (cheap HEAD checks)
                // We fallback to keeping the file if HEAD fails or last-modified is not provided.
                const current_date = new Date();
                const date_2_months_ago = new Date(current_date);
                date_2_months_ago.setMonth(date_2_months_ago.getMonth() - 2);

                const downloadedFilesMetadata = await Promise.all(
                    file_urls.map(async (file) => {
                        if (!file) return null;
                        try {
                            const response = await fetch(file, { 
                                method: "HEAD", 
                                headers: {
                                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36"
                                },
                                signal: AbortSignal.timeout(5000) 
                            });

                            if (!response.ok) {
                                // If HEAD is rejected (e.g. 405 Method Not Allowed), keep it.
                                return file;
                            }

                            const lastModified = response.headers.get("last-modified");
                            if (lastModified) {
                                if (new Date(lastModified) > date_2_months_ago) {
                                    return file;
                                } else {
                                    return null; // explicitly skip old files
                                }
                            }
                            
                            // If no last-modified header, we assume it might be relevant
                            return file;
                        } catch (error) {
                            console.warn("HEAD request error for: " + file, error);
                            // On network error/timeout, the server may just be blocking HEAD requests
                            return file;
                        }
                    })
                );
                const filteredFiles: string[] = downloadedFilesMetadata.filter((f): f is string => f !== null);

                // Phase 3: Kick off background job for file downloads + LLM extraction
                // createAndStartJob only awaits the DB insert (~1ms), then detaches
                const jobId = filteredFiles.length > 0
                    ? await createAndStartJob(filteredFiles)
                    : null;

                // Final Completion — stream closes now; client polls /jobs/:jobId for PDF results
                sendUpdate("completed", {
                    message: "Web processing complete. PDF extraction running in background.",
                    jobId,
                    summary: {
                        urls: allUrls,
                        phase_01_data: { pdf_links: file_urls, web_pages: web_pages },
                        phase_02_data: { markdownText: webMarkdow },
                        markdown_summary: markdown_summary,
                        summary_results: [],
                    }
                });



                closed = true;
                controller.close();

            } catch (error: unknown) {
                console.error("Stream Error:", error);
                sendError(error instanceof Error ? error.message : String(error));
            }
        }
    });

    return new Response(stream, {
        headers: {
            "Content-Type": "application/x-ndjson",
            "Cache-Control": "no-cache",
            "Connection": "keep-alive"
        }

    });
}


// 46.97 s  2 q - 10 url json07
// 

