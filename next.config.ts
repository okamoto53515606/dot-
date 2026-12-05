import type {NextConfig} from 'next';
import path from 'node:path';

const nextConfig: NextConfig = {
  output: 'standalone',
  // 親ディレクトリ (/home/workspace) の package-lock.json を拾って
  // プロジェクトルートを誤検出するのを防ぐ
  turbopack: {
    root: path.resolve(__dirname),
  },
  /* config options here */
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'placehold.co',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'picsum.photos',
        port: '',
        pathname: '/**',
      },
    ],
  },
};

export default nextConfig;
