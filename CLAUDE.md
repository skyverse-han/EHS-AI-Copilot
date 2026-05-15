# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

ComplianceVault is an Electron desktop app for AI-powered regulatory compliance assessment. Enterprises upload regulation documents (PDF/DOCX), the app parses them into individual articles, assesses compliance via AI reasoning or manual review, generates reports, and visualizes regulation relationships in a force-directed graph.

## Commands

```bash
npm run dev          # Start Vite dev server (port 3000) + Electron
npm run build        # Production build + electron-builder packaging
npm test             # Vitest in watch mode
npm run test:run     # Vitest single run (CI mode)
npm run test:ui      # Vitest with browser UI
```

Run a single test file: `npx vitest run src/path/to/file.test.ts`

## Architecture

### Process Model (Electron)

- **Main process** (`src/main/main.ts`): App lifecycle, ~30 IPC handlers, SQLite database, ONNX model inference
- **Preload** (`src/preload/preload.ts`): Exposes `window.electronAPI` via `contextBridge`
- **Renderer** (`src/renderer/`): React 18 SPA — no React Router, uses tab-based navigation from `uiStore`

### Key Subsystems

- **Database** (`src/db/`): SQLite via better-sqlite3, WAL mode, 5 tables (regulation_files, articles, reasoning_logs, reports, settings). Each company gets its own database file.
- **Multi-company** (`src/main/configManager.ts`): Config in `{userData}/companies.json`, company switching closes/reopens DB.
- **AI Reasoning** (`src/reasoning/ReasoningEngine.ts`): Local mode uses ONNX `all-MiniLM-L6-v2` embeddings + rule-based strictness scoring (modal verbs, quantitative thresholds, scope breadth). API mode calls Anthropic/OpenAI.
- **Knowledge Graph** (`src/store/graphStore.ts` + `RightPanel.tsx`): `react-force-graph-2d` visualization of regulation-article relationships.
- **IPC** (`src/ipc/ipcTypes.ts`): Channel constants and types for all renderer↔main communication.

### State Management (Zustand)

7 stores: `regulationStore` (core data, LRU-cached to 3 files), `companyStore`, `settingsStore`, `themeStore` (persisted), `uiStore` (persisted, keyboard shortcuts), `graphStore`, `uploadStore`.

### Styling

Tailwind CSS 3.4 with CSS custom properties for theming (`src/renderer/index.css`). Dark mode is default. Brand accents use amber/pink gradients. Inter font for UI, JetBrains Mono for code.

## Conventions

- **Language**: UI strings and code comments are in Simplified Chinese.
- **Path alias**: `@/` maps to `src/` (configured in tsconfig and vite).
- **Native modules**: `better-sqlite3`, `onnxruntime-node`, `electron-log` are externalized in vite config — do not bundle them.
- **Testing**: Vitest + jsdom. Setup file at `src/test/setup.ts` mocks `window.electronAPI`. Test files follow `src/**/*.{test,spec}.{ts,tsx}`.
- **Lazy loading**: `RightPanel` and `SettingsDialog` use `React.lazy` + `Suspense`.
- **Virtual scrolling**: Article lists use `react-window` for datasets >20 items.
- **Keyboard shortcuts**: Ctrl+B (toggle left panel), Ctrl+Shift+B (toggle right panel), Ctrl+, (settings).

## Data Flow

1. User uploads PDF/DOCX → `fileParser.ts` extracts text → IPC to main process
2. Main process stores in SQLite (`regulation_files` + `articles` tables)
3. Renderer fetches articles via IPC → Zustand store → UI
4. AI reasoning: local ONNX inference or API call → results stored in `reasoning_logs`
5. Reports generated as Markdown via `src/templates/reportGenerator.ts`
