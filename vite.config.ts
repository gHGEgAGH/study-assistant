import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['icon.svg', 'apple-touch-icon.png'],
        manifest: {
          id: '/',
          name: 'Stepwise',
          short_name: 'Stepwise',
          description:
            '面向数学一、英语一与408的智能阶段出卷、拍照批改、错题归档与查漏补缺系统。',
          theme_color: '#4F46E5',
          background_color: '#FAF9F6',
          display: 'standalone',
          display_override: ['standalone', 'minimal-ui'],
          orientation: 'any',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          globIgnores: [
            '**/pdf.worker*.mjs',
            '**/vendor-pdfjs*.js',
            '**/vendor-mammoth*.js',
            '**/vendor-jspdf*.js',
            '**/vendor-html2canvas*.js',
            '**/vendor-mermaid*.js',
            '**/html2canvas*.js',
          ],
          maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
          navigateFallbackDenylist: [/^\/api\//, /^\/pdfjs-cmaps\//, /^\/pdfjs-fonts\//],
          runtimeCaching: [
            {
              urlPattern: /\/assets\/(?:pdf\.worker.*|vendor-(?:pdfjs|mammoth|jspdf|html2canvas|mermaid).*|html2canvas.*)\.(?:m?js)$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'ondemand-heavy-libs-cache',
                expiration: {
                  maxEntries: 40,
                  maxAgeSeconds: 60 * 60 * 24 * 90,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/public\/past-exam-assets\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'past-exam-assets-cache',
                expiration: {
                  maxEntries: 300,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/cdn\.jsdelivr\.net\/npm\/katex.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'katex-assets-cache',
                expiration: {
                  maxEntries: 30,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.(?:googleapis|gstatic)\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    build: {
      chunkSizeWarningLimit: 500,
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-react',
                test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                priority: 30,
              },
              {
                name: 'vendor-supabase',
                test: /[\\/]node_modules[\\/]@supabase[\\/]/,
                priority: 25,
              },
              {
                name: 'vendor-katex',
                test: /[\\/]node_modules[\\/]katex[\\/]/,
                priority: 20,
              },
              {
                name: 'vendor-icons',
                test: /[\\/]node_modules[\\/]lucide-react[\\/]/,
                priority: 15,
              },
              {
                name: 'vendor-pdfjs',
                test: /[\\/]node_modules[\\/]pdfjs-dist[\\/]/,
                priority: 10,
              },
              {
                name: 'vendor-jspdf',
                test: /[\\/]node_modules[\\/](jspdf|fflate|pako)[\\/]/,
                priority: 10,
              },
              {
                name: 'vendor-html2canvas',
                test: /[\\/]node_modules[\\/](html2canvas-pro|dompurify|canvg)[\\/]/,
                priority: 10,
              },
              {
                name: 'vendor-mammoth',
                test: /[\\/]node_modules[\\/]mammoth[\\/]/,
                priority: 10,
              },
              {
                name: 'vendor-mermaid',
                test: /[\\/]node_modules[\\/](mermaid|@mermaid-js|dagre-d3-es|cytoscape(?:-cose-bilkent)?|d3(?:-[^\\/]+)?|khroma|stylis|chevrotain|@chevrotain|langium|roughjs)[\\/]/,
                priority: 10,
              },
            ],
          },
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
