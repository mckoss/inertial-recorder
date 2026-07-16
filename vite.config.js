import basicSsl from "@vitejs/plugin-basic-ssl";
import { defineConfig } from "vite";

export default defineConfig({
  base: process.env.GITHUB_PAGES === "1" ? "/inertial-recorder/" : "/",
  plugins: process.env.HTTPS === "1" ? [basicSsl()] : []
});
