import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';
import type { NextConfig } from 'next';

const projectDir = path.dirname(fileURLToPath(import.meta.url));
loadDotenv({ path: path.resolve(projectDir, '../../.env'), quiet: true });

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
};

export default nextConfig;
