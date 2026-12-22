/** @type {import('next').NextConfig} */
const isProduction = process.env.NODE_ENV === 'production';

const allowedImageHosts = [
  'cdn.shopify.com',
  'images.unsplash.com',
  ...(process.env.IMAGE_ALLOWED_HOSTS || '').split(','),
]
  .map((hostname) => hostname.trim())
  .filter(Boolean);

const imgSrcHosts = allowedImageHosts.map((hostname) => `https://${hostname}`).join(' ');
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isProduction ? '' : " 'unsafe-eval'"} https://accounts.google.com https://appleid.cdn-apple.com`,
  "style-src 'self' 'unsafe-inline' https://accounts.google.com",
  `img-src 'self' data: blob:${imgSrcHosts ? ` ${imgSrcHosts}` : ''}`,
  "font-src 'self' data:",
  "connect-src 'self' https://accounts.google.com https://appleid.apple.com",
  "frame-src 'self' https://accounts.google.com https://appleid.apple.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self' https://appleid.apple.com",
  "object-src 'none'",
].join('; ');

const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=()' },
  { key: 'Content-Security-Policy', value: contentSecurityPolicy },
  ...(isProduction
    ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }]
    : []),
];

const nextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  // 手机预览时不显示开发指示器，避免遮挡底部购买条
  devIndicators: false,
  // 允许局域网设备（手机预览）访问开发期资源；可用 DEV_ALLOWED_ORIGINS 追加
  allowedDevOrigins: [
    'localhost',
    '127.0.0.1',
    ...(process.env.DEV_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  ],
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: securityHeaders,
      },
    ];
  },
  images: {
    // 缓存转码后的 WebP 24 小时，减少 2vCPU 服务器重复图片压缩开销
    minimumCacheTTL: 86400,
    // 保持 Next 图片优化：按 sizes 输出合适尺寸的 WebP（默认格式，转码比 AVIF 快），手机不再下载 1400px 原图。
    // 首次转码后结果会缓存；若某个部署环境确实缺 sharp，再在那个环境单独设 unoptimized。
    remotePatterns: allowedImageHosts.map((hostname) => ({
      protocol: 'https',
      hostname,
      pathname: '/**',
    })),
  },
  // Turbopack 构建（Next.js 16 默认）
  turbopack: {},
};

export default nextConfig;
