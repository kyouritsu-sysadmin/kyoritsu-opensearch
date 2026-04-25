import { mkdir } from "node:fs/promises";
import path from "node:path";
import { prisma } from "../../../lib/prisma";
import { downloadMany, DOWNLOAD_DIR } from "./config";
import { processFiles, type ProcessedFile } from "../f1/preprocess";

/**
 * Creates a DownloadJob record in the DB (awaited — returns the jobId
 * immediately), then starts the actual download + LLM extraction as a
 * detached background Promise. The caller must NOT await this function
 * past getting the jobId.
 */
export async function createAndStartJob(urls: string[]): Promise<string> {
    const job = await prisma.downloadJob.create({
        data: {
            status: "pending",
            urls: JSON.stringify(urls),
        },
    });

    // Intentionally not awaited — runs after the stream closes
    runJob(job.id, urls).catch((err) => {
        console.error(`[jobRunner] unhandled crash for job ${job.id}:`, err);
    });

    return job.id;
}

async function runJob(jobId: string, urls: string[]): Promise<void> {
    await prisma.downloadJob.update({
        where: { id: jobId },
        data: { status: "running" },
    });

    // Create a session-scoped subdirectory so each job's files are isolated
    // and processFiles only sees files from this request.
    const sessionDir = path.join(DOWNLOAD_DIR, jobId);
    await mkdir(sessionDir, { recursive: true });

    try {
        const downloadResult = await downloadMany(urls, { destDir: sessionDir });

        // Pass the session directory directly — processFiles walks it and
        // only finds the files downloaded for this job.
        const processed: ProcessedFile[] = await processFiles(sessionDir);

        await prisma.downloadJob.update({
            where: { id: jobId },
            data: {
                status: "completed",
                results: JSON.stringify({ sessionDir, downloadResult, processed }),
            },
        });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[jobRunner] job ${jobId} failed:`, message);
        await prisma.downloadJob.update({
            where: { id: jobId },
            data: { status: "failed", error: message },
        });
    }
}
