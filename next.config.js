/** @type {import('next').NextConfig} */

// Static export: `npm run build` writes a plain site to ./out that any static host can serve.
// Hosting under a sub-path (e.g. GitHub Pages project sites at /<repo>/)? Build with
//   NEXT_PUBLIC_BASE_PATH=/<repo> npm run build
const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';

const nextConfig = {
  output: 'export',
  // Lets the e2e suite build a second copy (e.g. with a base path) without touching .next/ or out/.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  basePath,
  trailingSlash: true,
  images: { unoptimized: true },
  webpack: (config) => {
    // pdfjs-dist 3.x has a Node-only require('canvas'); never needed in the browser.
    config.resolve.alias.canvas = false;
    return config;
  },
};

module.exports = nextConfig;
