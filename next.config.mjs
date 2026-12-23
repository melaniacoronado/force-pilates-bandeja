/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    serverActions: { bodySizeLimit: "2mb" },
    // Marca playwright como externo en Server Components (Next.js 14)
    serverComponentsExternalPackages: ["playwright-core", "@sparticuz/chromium"],
  },
  webpack: (config, { isServer, nextRuntime }) => {
    // Solo el runtime de Node. El middleware compila para Edge, donde isServer
    // también es true: ahí playwright no se importa nunca, y reemplazar los
    // externals de Next rompe el bundle — los deja como `commonjs`, el loader
    // de Edge no sabe resolver los esquemas `node:` y el build truena pidiendo
    // 'buffer' y 'node:async_hooks' desde el adapter de Next.
    if (isServer && nextRuntime === "nodejs") {
      // playwright-core y @sparticuz/chromium son binarios nativos que no se pueden bundlear.
      // Usamos la forma de función (no array de strings) para NO romper el externals
      // original de Next.js, que maneja @supabase/supabase-js y otros paquetes del servidor.
      const originalExternals = config.externals;
      config.externals = async (ctx) => {
        const { request } = ctx;
        // Externalizar playwright y chromium antes que nada
        if (
          request === "playwright-core" ||
          request === "@sparticuz/chromium" ||
          (typeof request === "string" && request.startsWith("playwright-core/")) ||
          (typeof request === "string" && request.startsWith("@sparticuz/chromium/"))
        ) {
          return `commonjs ${request}`;
        }
        // Delegar todo lo demás al externals original de Next.js
        if (typeof originalExternals === "function") {
          return originalExternals(ctx);
        }
        if (Array.isArray(originalExternals)) {
          for (const ext of originalExternals) {
            if (typeof ext === "function") {
              const result = await ext(ctx);
              if (result !== undefined) return result;
            }
          }
        }
      };
    }
    return config;
  },
};

export default nextConfig;
