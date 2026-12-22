import type { NextConfig } from 'next';

const allowedImageHosts = [
  'cdn.shopify.com',
  'images.unsplash.com',
  ...(process.env.IMAGE_ALLOWED_HOSTS || '').split(','),
]
  .map((hostname) => hostname.trim())
  .filter(Boolean);

const nextConfig: NextConfig = {
  allowedDevOrigins: ['*.dev.coze.site'],
  images: {
    remotePatterns: allowedImageHosts.map((hostname) => ({
      protocol: 'https',
      hostname,
      pathname: '/**',
    })),
  },
  webpack: (config, { isServer }) => {
    if (!isServer) {
      // Exclude server-only modules from client bundle
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        net: false,
        tls: false,
        child_process: false,
        dns: false,
        'fs/promises': false,
      };
    }
    return config;
  },
};

export default nextConfig;
