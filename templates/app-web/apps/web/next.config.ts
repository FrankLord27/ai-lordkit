import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@app/contracts'],
};

export default nextConfig;
