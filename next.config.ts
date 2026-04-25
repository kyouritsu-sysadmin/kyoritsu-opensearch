import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: [
    "pdf-parse",
    "pdf2md",
    "mammoth",
    "xlsx",
  ],
};

export default nextConfig;
