"use client";

import {
    ActionBarPrimitive,
    AuiIf,
    ComposerPrimitive,
    MessagePrimitive,
    ThreadPrimitive,
    useThreadRuntime,
    useMessage,
} from "@assistant-ui/react";
import React, { FC, useState, useContext } from "react";
import {
    ArrowUpIcon,
    CopyIcon,
    PaperclipIcon,
    RefreshCwIcon,
    Square,
    Share,
    Download,
    ThumbsUp,
    ThumbsDown,
    MoreHorizontal,
    ChevronDown,
    ChevronUp,
    Mic,
    CornerDownLeft,
} from "lucide-react";

import { MarkdownText } from "@/components/markdown-text";
import { TooltipIconButton } from "@/components/tooltip-icon-button";
import {
    ComposerAttachments,
    UserMessageAttachments,
} from "@/components/attachment";

export const Perplexity: FC = () => {
    return (
        <ThreadPrimitive.Root
            className="box-border h-full bg-[#f9fafb] text-slate-900 font-sans"
            style={{
                ["--thread-max-width" as string]: "48rem",
            }}
        >
            <AuiIf condition={(s) => s.thread.messages.length === 0 && !s.thread.isRunning}>
                <ThreadWelcome />
            </AuiIf>
            <AuiIf condition={(s) => !s.thread.isEmpty}>
                <ThreadPrimitive.Viewport className="flex h-full flex-col items-center overflow-y-scroll scroll-smooth bg-inherit px-4 pt-8 pb-32">
                    <ThreadPrimitive.Messages>
                        {({ message }) =>
                            message.role === "user" ? <UserMessage /> : <AssistantMessage />
                        }
                    </ThreadPrimitive.Messages>

                    <div className="min-h-8 grow" />

                    <div className="fixed bottom-0 left-0 right-0 flex w-full flex-col items-center justify-end bg-gradient-to-t from-[#f9fafb] via-[#f9fafb] to-transparent pb-6 pt-10 px-4">
                        <div className="w-full max-w-(--thread-max-width)">
                            <Composer />
                        </div>
                    </div>
                </ThreadPrimitive.Viewport>
            </AuiIf>
        </ThreadPrimitive.Root>
    );
};

const ThreadWelcome: FC = () => {
    return (
        <div className="flex h-full w-full items-center justify-center px-4">
            <div className="flex w-full max-w-[48rem] grow flex-col gap-10 items-center justify-center">
                {/* Brand header with breathing orb background */}
                <div className="relative flex flex-col items-center gap-3 text-center">
                    {/* Breathing orbs – sit behind everything via negative z-index */}
                    <div
                        className="pointer-events-none absolute rounded-full blur-3xl"
                        style={{
                            width: "500px", height: "400px",
                            top: "50%", left: "0%",
                            transform: "translate(-50%, -60%)",
                            background: "radial-gradient(ellipse at center, rgba(81, 220, 255, 0.35) 0%, transparent 100%)",
                            zIndex: 0,
                            animation: "orb-breathe-1 6s ease-in-out infinite",
                        }}
                    />
                    <div
                        className="pointer-events-none absolute rounded-full blur-3xl"
                        style={{
                            width: "400px", height: "350px",
                            top: "45%", left: "30%",
                            transform: "translate(-50%, -40%)",
                            background: "radial-gradient(ellipse at center, rgba(68, 241, 227, 0.25) 4%, transparent 100%)",
                            zIndex: 0,
                            animation: "orb-breathe-2 10s ease-in-out infinite 1s",
                        }}
                    />

                    {/* Text content sits above orbs */}
                    <div className="relative text-center" style={{ zIndex: 1, textShadow: "0 0 20px rgba(255,255,255,0.8)" }}>
                        <p className="text-sm font-bold uppercase tracking-[0.25em] text-blue-600/80 mb-3">
                            Welcome to
                        </p>
                        <h1 className="font-extrabold text-4xl md:text-5xl text-slate-900 tracking-tight leading-tight">
                            Kyoritsu{" "}
                            <span className="bg-gradient-to-r from-blue-700 via-indigo-600 to-indigo-500 bg-clip-text text-transparent">
                                Intelligent Search
                            </span>
                        </h1>
                        <p className="mt-4 text-slate-600 text-lg font-medium max-w-lg mx-auto leading-relaxed">
                            AI-powered procurement intelligence for <span className="text-slate-900">Japanese infrastructure</span> projects
                        </p>
                    </div>
                </div>

                <Composer isWelcome />
            </div>
        </div>
    );
};

import { ConfigContext, LinksContext } from "./page";
import type { Config } from "./page";

const ConfigPopover = () => {
    const [isOpen, setIsOpen] = useState(false);
    const { config, setConfig } = (useContext(ConfigContext) ?? {
        config: { domain: "", info: "", gp: "", source: "", temporal: "" } as Config,
        setConfig: (_: Config) => { },
    }) as { config: Config; setConfig: (c: Config) => void };

    const threadRuntime = useThreadRuntime();

    const handleAdd = () => {
        const query = Object.values(config).filter(Boolean).join(" ");
        threadRuntime.composer.setText(query);
        setIsOpen(false);
    };

    return (
        <div className="relative flex items-center">
            <button
                type="button"
                onClick={() => setIsOpen(!isOpen)}
                className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-slate-600 bg-slate-100/60 hover:bg-slate-200/80 rounded-full transition-colors"
            >
                Config
                {isOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>

            {isOpen && (
                <div className="absolute bottom-full right-0 mb-3 w-72 bg-white rounded-xl shadow-[0_8px_30px_rgb(0,0,0,0.12)] border border-slate-100 p-4 z-50 flex flex-col gap-3">
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2 mb-1">
                        <h4 className="text-sm font-semibold text-slate-800">Search Parameters</h4>
                        <span className="text-[10px] uppercase font-bold tracking-wider text-blue-500 bg-blue-50 px-2 py-0.5 rounded-full">POC</span>
                    </div>
                    {Object.entries(config).map(([key, value]) => (
                        <div key={key} className="flex flex-col gap-1">
                            <label className="text-xs font-semibold text-slate-400 uppercase tracking-wide">{key}</label>
                            <input
                                type="text"
                                value={String(value)}
                                onChange={(e) => setConfig({ ...config, [key]: e.target.value } as Config)}
                                className="w-full text-sm font-medium text-slate-700 px-2.5 py-1.5 border border-slate-200 rounded-lg outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 transition-shadow bg-slate-50 focus:bg-white"
                            />
                        </div>
                    ))}
                    {/* Add button */}
                    <button
                        type="button"
                        onClick={handleAdd}
                        className="mt-1 w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-sm font-semibold transition-colors"
                    >
                        <ArrowUpIcon className="w-3.5 h-3.5" />
                        Add to Input
                    </button>
                </div>
            )}
        </div>
    );
};

const Composer: FC<{ isWelcome?: boolean }> = ({ isWelcome }) => {
    return (
        <div className="w-full relative flex flex-col items-center">
            <div className="w-full rounded-[1.5rem] bg-white p-1.5 shadow-[0_2px_15px_-3px_rgba(0,0,0,0.07),0_10px_20px_-2px_rgba(0,0,0,0.04)] border border-slate-200/60 ring-1 ring-slate-100 z-10 transition-all focus-within:ring-slate-200 focus-within:shadow-[0_8px_30px_rgb(0,0,0,0.08)]">
                <ComposerPrimitive.Root className="flex w-full flex-col bg-transparent">
                    <ComposerAttachments />
                    <ComposerPrimitive.Input
                        rows={1}
                        autoFocus
                        placeholder={isWelcome ? "Ask anything..." : "Ask a follow-up"}
                        className="w-full max-h-40 resize-none border-none bg-transparent px-5 py-4 text-slate-800 text-lg outline-none placeholder:text-slate-300 focus:ring-0 disabled:cursor-not-allowed"
                    />
                    <div className="flex items-center justify-between px-2 pt-1 pb-1">
                        <div className="flex items-center gap-2">
                            <ComposerPrimitive.AddAttachment asChild>
                                <button
                                    type="button"
                                    className="size-9 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center transition-colors"
                                    title="Add Attachment"
                                >
                                    <PaperclipIcon className="size-5" />
                                </button>
                            </ComposerPrimitive.AddAttachment>
                        </div>

                        <div className="flex items-center gap-2.5">
                            <ConfigPopover />
                            <button type="button" title="Voice Input" className="p-2 text-slate-400 hover:text-slate-700 transition-colors rounded-full hover:bg-slate-100">
                                <Mic className="size-5" />
                            </button>
                            <ComposerAction />
                        </div>
                    </div>
                </ComposerPrimitive.Root>
            </div>
            <div className="hidden sm:block text-xs text-slate-400 mt-3 font-medium">
                Pro: Free preview of advanced search enabled. <span className="underline hover:text-slate-600 cursor-pointer transition-colors">Learn more</span>
            </div>
        </div>
    );
};

const ComposerAction: FC = () => {
    return (
        <>
            <AuiIf condition={(s) => !s.thread.isRunning}>
                <ComposerPrimitive.Send asChild>
                    <button
                        title="Send"
                        className="size-10 rounded-full bg-slate-800 flex items-center justify-center text-white transition-colors hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        <ArrowUpIcon className="size-[1.1rem]" strokeWidth={2.5} />
                    </button>
                </ComposerPrimitive.Send>
            </AuiIf>
            <AuiIf condition={(s) => s.thread.isRunning}>
                <ComposerPrimitive.Cancel asChild>
                    <button
                        title="Cancel"
                        className="size-10 rounded-full bg-slate-800 flex items-center justify-center text-white transition-colors hover:bg-slate-700"
                    >
                        <Square className="size-4" fill="currentColor" strokeWidth={3} />
                    </button>
                </ComposerPrimitive.Cancel>
            </AuiIf>
        </>
    );
};

const UserMessage: FC = () => {
    return (
        <MessagePrimitive.Root className="relative w-full max-w-(--thread-max-width) flex justify-end py-4">
            <UserMessageAttachments />
            <div className="max-w-[85%] bg-slate-100/80 rounded-[1.5rem] px-5 py-3.5 text-[1.05rem] text-slate-800 font-medium">
                <MessagePrimitive.Parts />
            </div>
        </MessagePrimitive.Root>
    );
};

const AssistantMessage: FC = () => {
    const [activeTab, setActiveTab] = useState<"answer" | "links">("answer");
    const { metadata } = useMessage();
    const globalLinks = useContext(LinksContext);

    // Use metadata-associated links if available (for historical correctness),
    // otherwise fallback to global links (for the current running message).
    const links = (metadata?.links as any[]) || globalLinks;

    return (
        <MessagePrimitive.Root className="relative w-full max-w-(--thread-max-width) py-6 flex flex-col gap-5">
            {/* Status indicator */}
            <div className="flex items-center gap-2 text-xs text-slate-500 font-medium select-none cursor-pointer hover:text-slate-700 transition-colors w-fit">
                <div className="w-5 h-5 rounded-full bg-slate-200/60 flex items-center justify-center">
                    <RefreshCwIcon className="w-3 h-3 text-slate-400" />
                </div>
                Completed {links.length > 0 ? "2" : "1"} steps{" "}
                <ChevronDown className="w-3.5 h-3.5 ml-0.5 opacity-60" />
            </div>

            <div className="wrap-break-word text-slate-800 text-[1.05rem] leading-[1.8]">
                {/* Tabs */}
                <div className="flex items-center gap-6 border-b border-slate-100 mb-5 pb-0">
                    <button
                        onClick={() => setActiveTab("answer")}
                        className={`pb-2 border-b-[3px] tracking-wide text-sm font-semibold transition-colors ${activeTab === "answer"
                                ? "text-slate-800 border-slate-800"
                                : "text-slate-400 border-transparent hover:text-slate-600"
                            }`}
                    >
                        Answer
                    </button>
                    <button
                        onClick={() => setActiveTab("links")}
                        className={`pb-2 border-b-[3px] tracking-wide text-sm font-medium transition-colors flex items-center gap-1.5 ${activeTab === "links"
                                ? "text-slate-800 border-slate-800 font-semibold"
                                : "text-slate-400 border-transparent hover:text-slate-600"
                            }`}
                    >
                        Links
                        {links.length > 0 && (
                            <span className="inline-flex items-center justify-center text-[10px] font-bold bg-slate-100 text-slate-500 rounded-full px-1.5 py-0.5 min-w-[1.2rem]">
                                {links.length}
                            </span>
                        )}
                    </button>
                </div>

                {/* Answer tab content */}
                {activeTab === "answer" && (
                    <MessagePrimitive.Parts>
                        {({ part }) => {
                            if (part.type === "text") return <MarkdownText />;
                            return null;
                        }}
                    </MessagePrimitive.Parts>
                )}

                {/* Links tab content */}
                {activeTab === "links" && (
                    <div className="flex flex-col gap-2.5">
                        {links.length === 0 ? (
                            <p className="text-slate-400 text-sm italic py-4">
                                No links extracted yet. Results appear here once the search completes.
                            </p>
                        ) : (
                            links.map((link, i) => (
                                <a
                                    key={i}
                                    href={link.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="group flex flex-col gap-1 p-3.5 rounded-xl border border-slate-200 bg-white hover:border-slate-300 hover:shadow-sm transition-all no-underline"
                                >
                                    <div className="flex items-center gap-2">
                                        {link.type === "pdf" ? (
                                            <span className="text-[10px] font-bold uppercase tracking-wider bg-rose-50 text-rose-500 border border-rose-100 rounded px-1.5 py-0.5 shrink-0">PDF</span>
                                        ) : (
                                            <span className="text-[10px] font-bold uppercase tracking-wider bg-blue-50 text-blue-500 border border-blue-100 rounded px-1.5 py-0.5 shrink-0">WEB</span>
                                        )}
                                        <span className="text-xs text-slate-400 truncate">{link.source}</span>
                                    </div>
                                    <p className="text-sm font-semibold text-slate-800 group-hover:text-blue-600 transition-colors leading-snug line-clamp-2">
                                        {link.title}
                                    </p>
                                    {link.snippet && (
                                        <p className="text-xs text-slate-500 line-clamp-2 leading-relaxed">{link.snippet}</p>
                                    )}
                                </a>
                            ))
                        )}
                    </div>
                )}
            </div>

            {/* Action Footer */}
            <AssistantActionBar links={links} />

            {/* Follow-ups Section */}
            <div className="mt-2 border-t border-slate-100 pt-5">
                <h3 className="text-sm font-semibold text-slate-400 uppercase tracking-wider mb-3 flex items-center gap-2">
                    <CornerDownLeft className="w-4 h-4 opacity-70" /> Follow-ups
                </h3>
                <div className="flex flex-col gap-2">
                    {["What are the new rules for 2026?", "Show me detailed specs for lighting.", "Are there any constraints for Miyakazi region?"].map((q, i) => (
                        <button key={i} className="text-left w-full px-4 py-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium flex items-center justify-between group transition-all hover:border-slate-300">
                            <span>{q}</span>
                            <CornerDownLeft className="w-4 h-4 opacity-0 group-hover:opacity-100 text-blue-500 transition-opacity" />
                        </button>
                    ))}
                </div>
            </div>
        </MessagePrimitive.Root>
    );
};

const AssistantActionBar: FC<{ links?: any[] }> = ({ links = [] }) => {
    return (
        <ActionBarPrimitive.Root
            hideWhenRunning
            autohide="not-last"
            autohideFloat="single-branch"
            className="flex items-center justify-between text-slate-400 mt-2 flex-wrap gap-y-3"
        >
            {/* Left controls */}
            <div className="flex items-center gap-1">
                <TooltipIconButton tooltip="Share" className="text-slate-400 hover:bg-slate-100 hover:text-slate-700 rounded-full p-2 transition-colors">
                    <Share className="w-4 h-4" />
                </TooltipIconButton>
                <TooltipIconButton tooltip="Download" className="text-slate-400 hover:bg-slate-100 hover:text-slate-700 rounded-full p-2 transition-colors">
                    <Download className="w-4 h-4" />
                </TooltipIconButton>
                <ActionBarPrimitive.Copy asChild>
                    <TooltipIconButton tooltip="Copy" className="text-slate-400 hover:bg-slate-100 hover:text-slate-700 rounded-full p-2 transition-colors">
                        <CopyIcon className="w-4 h-4" />
                    </TooltipIconButton>
                </ActionBarPrimitive.Copy>
                <ActionBarPrimitive.Reload asChild>
                    <TooltipIconButton tooltip="Refresh" className="text-slate-400 hover:bg-slate-100 hover:text-slate-700 rounded-full p-2 transition-colors">
                        <RefreshCwIcon className="w-4 h-4" />
                    </TooltipIconButton>
                </ActionBarPrimitive.Reload>
            </div>

            {/* Middle source indicator */}
            <div
                onClick={() => {
                    // We can't easily trigger the parent's tab change here without more props, 
                    // but we can at least show the count.
                }}
                className="flex items-center gap-2.5 px-3.5 py-1.5 rounded-full border border-slate-200 bg-white text-xs font-semibold text-slate-500 shadow-sm cursor-pointer hover:bg-slate-50 transition-colors"
            >
                <div className="flex -space-x-1.5">
                    <div className="w-5 h-5 rounded-full bg-blue-100 border-2 border-white z-20"></div>
                    <div className="w-5 h-5 rounded-full bg-rose-100 border-2 border-white z-10"></div>
                    <div className="w-5 h-5 rounded-full bg-emerald-100 border-2 border-white z-0"></div>
                </div>
                {links.length} sources
            </div>

            {/* Right controls */}
            <div className="flex items-center gap-1">
                <button className="text-slate-400 hover:text-slate-600 hover:bg-slate-100 p-2 rounded-full transition-colors"><ThumbsUp className="w-4 h-4" /></button>
                <button className="text-slate-400 hover:text-slate-600 hover:bg-slate-100 p-2 rounded-full transition-colors"><ThumbsDown className="w-4 h-4" /></button>
                <button className="text-slate-400 hover:text-slate-600 hover:bg-slate-100 p-2 rounded-full transition-colors"><MoreHorizontal className="w-4 h-4" /></button>
            </div>

        </ActionBarPrimitive.Root>
    );
};