import Firecrawl from "@mendable/firecrawl-js";

interface ScrapeJob {
    status: string,
    data: string;
    creditsUsed: number;
    total: number;
    title: string;
    url: string;

}


interface JobMetadata {
    jobId: string;
    status: string;
    data: string;
    creditsUsed: number;
    total: number;
    title: string;
    url: string;
}

export async function crawlWebPages(urls: string[]) {
    try {
        const firecrawl = new Firecrawl({ apiKey: process.env.FIRECRAWL_API_KEY || "" });

        const scrapeJob = await firecrawl.batchScrape(urls,
            {
                options: {
                    formats: ['markdown', 'links']
                },
                pollInterval: 2,
                maxConcurrency: 10,
                timeout: 60000,
            });

        // Ensure we actually got a successful response and data exists
        if (scrapeJob.status !== "completed" || !scrapeJob.data) {
            throw new Error(`Firecrawl scrape failed: ${JSON.stringify(scrapeJob)}`);
        }

        const markdownList: string[] = [];
        const webpageUrls: string[] = [];
        const pdfUrls: string[] = [];

        // Iterate directly over scrapeJob.data which is the array of document results
        for (const item of scrapeJob.data) {
            if (item.markdown) {
                markdownList.push(item.markdown);
            }
            
            // Firecrawl natively returns links when formats: ['links'] is requested
            const links = (item as any).links || [];
            if (Array.isArray(links)) {
                for (const link of links) {
                    if (typeof link === 'string') {
                        if (link.toLowerCase().includes('.pdf')) {
                            pdfUrls.push(link);
                        } else if (link.startsWith('http')) {
                            webpageUrls.push(link);
                        }
                    }
                }
            }
        }

        

        return {
             markdownList,
             webpageUrls,
             pdfUrls
        };
    }
    catch (error: any) {
        console.error("Error scraping webpages:", error);
        throw new Error(error.message);
    }
}


// const url: string = "https://www.pref.miyagi.jp/soshiki/jyohokokai/r080407kouhou.html";

// const result = await crawlWebPages([url]);

// console.log(result);

