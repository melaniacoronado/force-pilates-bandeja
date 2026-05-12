/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    serverActions: { bodySizeLimit: "2mb" },
  },
  // playwright-core y @sparticuz/chromium son binarios nativos —
  // no se pueden bundlear, deben quedar como dependencias externas en Vercel
  serverExternalPackages: ["playwright-core", "@sparticuz/chromium"],
};

export default nextConfig;
