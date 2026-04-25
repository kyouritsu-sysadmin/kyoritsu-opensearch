"use client";

import { AssistantRuntimeProvider, useLocalRuntime } from "@assistant-ui/react";
import type { ChatModelAdapter } from "@assistant-ui/react";
import { Perplexity } from "./perplexity";
import { createContext, useState, useRef } from "react";

export const ConfigContext = createContext<any>(null);

export type Config = {
  domain: string;
  info: string;
  gp: string;
  source: string;
  temporal: string;
};
export type SearchLink = { title: string; url: string; source: string; snippet: string; type: "pdf" | "web" };
export const LinksContext = createContext<SearchLink[]>([]);

export default function Home() {
  const [config, setConfig] = useState({
    domain: "道路 高速道路 トンネル 照明",
    info: "入札 公告 調達",
    gp: "宮崎",
    source: "-milt -go.jp 政府のウェブサイト",
    temporal: "令和8年度 2026",
  });
  const [links, setLinks] = useState<SearchLink[]>([]);

  // Use refs so the adapter always reads the latest values without needing to recreate the runtime.
  const configRef = useRef(config);
  configRef.current = config;

  // Expose setLinks via ref so the adapter (a stable object) can call it on every new run.
  const setLinksRef = useRef(setLinks);
  setLinksRef.current = setLinks;

  const adapter: ChatModelAdapter = {
    async *run({ messages, abortSignal }) {
      // ── Reset stale data from previous request immediately ──
      setLinksRef.current([]);

      const latestConfig = configRef.current;
      const lastUserMsg = [...messages].reverse().find((m) => m.role === "user");
      const userText = lastUserMsg?.content
        .filter((c) => c.type === "text")
        .map((c: any) => c.text)
        .join(" ") || "";

      yield { content: [{ type: "text", text: "🔍 Starting search pipeline..." }] };

      let markdownAggregated = "";
      let accumulatedLinks: SearchLink[] = [];

      try {
        const response = await fetch("/api/search/l1", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            domain: userText || latestConfig.domain,
            info: latestConfig.info,
            gp: latestConfig.gp,
            source: latestConfig.source,
            temporal: latestConfig.temporal,
          }),
          signal: abortSignal,
        });

        if (!response.body) throw new Error("No response body");

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const data = JSON.parse(line);

              if (data.step === "status") {
                yield { 
                  content: [{ type: "text", text: (markdownAggregated ? markdownAggregated + "\n\n" : "") + `> ⏳ ${data.message}` }],
                  metadata: { links: [...accumulatedLinks] }
                };
              } else if (data.step === "queries_generated") {
                const queryList = (data.queries as string[]).map((q: string, i: number) => `${i + 1}. ${q}`).join("\n");
                yield { 
                  content: [{ type: "text", text: `> ⏳ Executing search queries...\n\n**Generated Queries:**\n${queryList}` }],
                  metadata: { links: [...accumulatedLinks] }
                };
              } else if (data.step === "serp_completed") {
                const extracted: SearchLink[] = [];
                const fileRegex = /\.(pdf|xlsx|xls|docx|doc)([\?#]|$)/i;
                for (const report of (data.reports ?? [])) {
                  for (const result of (report.results ?? [])) {
                    if (result.link) {
                      extracted.push({
                        title: result.title ?? result.link,
                        url: result.link,
                        source: result.source ?? (result.link.startsWith("http") ? new URL(result.link).hostname : "Web"),
                        snippet: result.snippet ?? "",
                        type: fileRegex.test(result.link) ? "pdf" : "web",
                      });
                    }
                  }
                }
                accumulatedLinks = [...accumulatedLinks, ...extracted];
                // Deduplicate links by URL
                accumulatedLinks = Array.from(new Map(accumulatedLinks.map(l => [l.url, l])).values());
                setLinksRef.current(accumulatedLinks);
                yield { metadata: { links: [...accumulatedLinks] } };
              } else if (data.step === "crawl_completed") {
                const newLinks: SearchLink[] = [];
                const fileRegex = /\.(pdf|xlsx|xls|docx|doc)([\?#]|$)/i;
                
                const pdfs = data.data?.pdfUrls ?? [];
                const pages = data.data?.webpageUrls ?? [];
                
                for (const url of [...pdfs, ...pages]) {
                   if (!url) continue;
                   newLinks.push({
                      title: url.split("/").pop() || url,
                      url: url,
                      source: "Crawl",
                      snippet: "Deep link found during crawl.",
                      type: fileRegex.test(url) ? "pdf" : "web"
                   });
                }
                
                accumulatedLinks = [...accumulatedLinks, ...newLinks];
                accumulatedLinks = Array.from(new Map(accumulatedLinks.map(l => [l.url, l])).values());
                setLinksRef.current(accumulatedLinks);
                yield { metadata: { links: [...accumulatedLinks] } };
              } else if (data.step === "markdown_summary") {
                markdownAggregated = data.data ?? "";
                yield { 
                  content: [{ type: "text", text: markdownAggregated }],
                  metadata: { links: [...accumulatedLinks] }
                };
              } else if (data.step === "completed") {
                const jobNote = data.jobId
                  ? `\n\n---\n📄 PDF extraction running in background — **Job ID:** \`${data.jobId}\``
                  : "";
                yield { 
                  content: [{ type: "text", text: markdownAggregated + jobNote }],
                  metadata: { links: [...accumulatedLinks] }
                };
              } else if (data.step === "error") {
                yield { 
                  content: [{ type: "text", text: `❌ **Error:** ${data.message}` }],
                  metadata: { links: [...accumulatedLinks] }
                };
              }
            } catch (e) {
              console.warn("Stream parse error:", e);
              // skip unparseable partial chunks
            }
          }
        }
      } catch (err: any) {
        if (err.name !== "AbortError") {
          yield { 
            content: [{ type: "text", text: `❌ **Error:** ${err.message}` }],
            metadata: { links: [...accumulatedLinks] }
          };
        }
      }
    },
  };

  const runtime = useLocalRuntime(adapter);

  return (
    <ConfigContext.Provider value={{ config, setConfig }}>
      <LinksContext.Provider value={links}>
        <AssistantRuntimeProvider runtime={runtime}>
          <div className="h-screen w-screen bg-[#f9fafb]">
            <Perplexity />
          </div>
        </AssistantRuntimeProvider>
      </LinksContext.Provider>
    </ConfigContext.Provider>
  );
}
