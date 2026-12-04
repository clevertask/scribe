import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { createAttachmentDemoStorage } from "./attachment-storage.ts";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "attachment-demo-storage",
      configureServer(server) {
        const middleware = createAttachmentDemoStorage();
        server.middlewares.use((request, response, next) => {
          void middleware(request, response, next);
        });
      },
    },
  ],
  optimizeDeps: {
    include: ["@clevertask/scribe"],
  },
  resolve: {
    dedupe: ["react", "react-dom"],
  },
});
