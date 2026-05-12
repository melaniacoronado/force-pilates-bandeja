/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    serverActions: { bodySizeLimit: "2mb" },
    // Next.js 14: los paquetes nativos van aquí (en Next 15 se llama serverExternalPackages)
    serverComponentsExternalPackages: ["playwright-core", "@sparticuz/chromium"],
  },
  webpack: (config, { isServer }) => {
    if (isServer) {
      // Evita que webpack intente bundlear playwright-core y sus dependencias nativas
      config.externals = [
        ...(Array.isArray(config.externals) ? config.externals : [config.externals]),
        "playwright-core",
        "@sparticuz/chromium",
      ];
    }
    return config;
  },
};

export default nextConfig;
