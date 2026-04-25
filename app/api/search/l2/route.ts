import { type NextRequest, NextResponse } from "next/server";
import { InferenceClient } from "@huggingface/inference";
import { getJson } from "serpapi";

interface OrganicResult {
  position: number;
  title: string;
  link: string;
  date?: string;
  snippet: string;
  snippet_highlighted_words: string[];
  source: string;
}

interface SearchReport {
  query: string;
  locationRequested: string;
  locationUsed: string;
  results: OrganicResult[];
}


export async function POST(request: NextRequest) {

    try {

        // Phase 0: Query Generation from user input 

        const data = await request.json();

        const { domain, info, gp, source, temporal } = data;

        console.log("Domain:", domain);
        console.log("Info:", info);
        console.log("GP:", gp);
        console.log("Source:", source);
        console.log("Temporal:", temporal);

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
            1. Output ONLY 3 search queries, one per line. No introduction, no explanations.
            2. Diversity Rule: Each query must use a different combination of the input variables to avoid redundant results.
            3. Language: Use Japanese for technical keywords (e.g., 入札, 公告) and geography, as these yield better results for Japanese infrastructure.
            4. Operators: Use advanced operators like "site:" if a specific Source is provided, or "OR" to group synonyms.
            5. Format: Space-separated keywords (BCC style) rather than natural language sentences.
            6. Consider the date as a prime factor for the search query as freshness of information is of utmost importance in the B2B industrial lighting sector.
    ]`

        const userContent = `
                    Domain: ${domain}
                    Info Type: ${info}
                    Geography: ${gp}
                    Source: ${source}
                    Temporal: ${temporal}
                    `.trim();

        

        const searchQueries = [
            '宮城県 道路 照明 入札 公告 令和8年',
            '高速道路 トンネル 照明 調達 site:政府 2026/4/14',
            '宮城県 高速道路 照明 OR 道路照明 公告 政府 令和8年 2026/4/14'
        ]
        // Phase 1: Layer 1 Search with SerpAPI 

        // Array to store the fully structured data for all queries
        const allSearchReports: SearchReport[] = [];
        // Array to store just the URLs for quick access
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
                tbs: temporal,
                async: true
            });

            const searchParams = serpOutput.search_parameters || {};
            const organicResults = serpOutput.organic_results || [];

            // Extract the required fields for organic results
            const structuredResults: OrganicResult[] = organicResults.map((res: any) => {
                // Keep track of URLs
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
                    source: res.source
                };
            });

            // Create the report for this specific query
            const report: SearchReport = {
                query: searchParams.q || item,
                locationRequested: searchParams.location_requested || "",
                locationUsed: searchParams.location_used || "",
                results: structuredResults
            };

            allSearchReports.push(report);
        }

        // Return both the full structured data and the flat list of URLs
        return NextResponse.json({ 
            urls: allUrls,
            reports: allSearchReports 
        });


    }
    catch (error) {
        console.error("Error searching:", error);
        return NextResponse.json({ error: "Failed to search" }, { status: 500 });
    }
}


