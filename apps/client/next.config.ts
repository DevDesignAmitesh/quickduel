import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactCompiler: true,
  // Workspace packages ship TypeScript source.
  transpilePackages: ["@repo/validators"],
};

export default nextConfig;
