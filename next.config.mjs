/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  // 手机预览时不显示开发指示器，避免遮挡底部购买条
  devIndicators: false,
  // 允许局域网设备（手机预览）访问开发期资源；可用 DEV_ALLOWED_ORIGINS 追加
  allowedDevOrigins: [
    '192.168.5.201',
    'localhost',
    '127.0.0.1',
    ...(process.env.DEV_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  ],
  images: {
    // 保持 Next 图片优化：按 sizes 输出合适尺寸的 WebP（默认格式，转码比 AVIF 快），手机不再下载 1400px 原图。
    // 首次转码后结果会缓存；若某个部署环境确实缺 sharp，再在那个环境单独设 unoptimized。
    remotePatterns: ['cdn.shopify.com', 'images.unsplash.com', ...(process.env.IMAGE_ALLOWED_HOSTS || '').split(',')]
      .map(hostname => hostname.trim()).filter(Boolean)
      .map(hostname => ({ protocol: 'https', hostname, pathname: '/**' })),
  },
  // Turbopack 构建（Next.js 16 默认）
  turbopack: {},
};

export default nextConfig;