import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  webpack: (config) => {
    config.resolve.extensionAlias = {
      ".js": [".ts", ".js"],
      ".jsx": [".tsx", ".jsx"],
    };
    return config;
  },
  // onnxruntime-node ships binaries for every OS. Vercel runs linux x64, and
  // bundling the rest made /api/extension/visual-scan ~352 MB, over the
  // 250 MB function limit, so every deploy since the visual model landed failed.
  outputFileTracingExcludes: {
    "/api/extension/visual-scan": [
      "./node_modules/onnxruntime-node/bin/napi-v*/darwin/**",
      "./node_modules/onnxruntime-node/bin/napi-v*/win32/**",
      "./node_modules/onnxruntime-node/bin/napi-v*/linux/arm64/**",
      "./node_modules/onnxruntime-node/bin/**/libonnxruntime_providers_cuda*",
      "./node_modules/onnxruntime-node/bin/**/libonnxruntime_providers_tensorrt*",
    ],
  },
  outputFileTracingIncludes: {
    "/api/extension/visual-scan": [
      "./lib/visual/model.onnx",
      "./lib/visual/model.onnx.data",
      "./lib/visual/model.meta.json",
      "./lib/visual/thresholds.json",
    ],
  },
  async redirects() {
    return [
      {
        source: "/:path*",
        has: [{ type: "host", value: "www.shopsherpa.org" }],
        destination: "https://shopsherpa.org/:path*",
        permanent: true,
      },
      {
        source: "/aeo",
        destination: "/",
        permanent: true,
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/:all*(svg|jpg|jpeg|png|gif|ico|webp|avif)",
        locale: false,
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
    ];
  },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "images.unsplash.com",
      },
    ],
  },
};

export default nextConfig;
