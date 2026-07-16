#!/usr/bin/env node

console.log(`Usage: npm run <script>

Scripts:
  dev       Start Vite on all interfaces for phone testing.
  dev:https Start Vite with a local HTTPS certificate.
  build     Build static assets into dist/.
  build:pages Build static assets for GitHub Pages.
  preview   Serve the production build on all interfaces.
  help      Show this help text.

Defaults:
  dev host: 0.0.0.0
  app version: read from package.json and index asset query strings

Files:
  index.html
  styles.css
  app.js
`);
