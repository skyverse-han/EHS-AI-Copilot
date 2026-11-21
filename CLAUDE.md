# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

ComplianceVault is an Electron 28 desktop app for AI-powered regulatory compliance assessment. Enterprises upload regulation documents (PDF/DOCX), the app parses them into individual articles, assesses compliance via AI reasoning or manual review, generates reports, and visualizes regulation relationships through keyword-based matching.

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

- **Main process** (`src/main/main.ts`): App lifecycle, ~30 IPC handlers, SQLite database, ONNX model inference, path security validation
- **Preload** (`src/preload/preload.ts`): Exposes `window.electronAPI` via `contextBridge` — all renderer↔main communication goes through this bridge
- **Renderer** (`src/renderer/`): React 18 SPA — uses `uiStore` for tab-based navigation (no React Router for main navigation, only `react-router-dom` used in `VaultSetup.tsx`)

### Key Subsystems

- **Database** (`src/db/`): SQLite via better-sqlite3, WAL mode, foreign keys enabled, 6 tables (regulation_files, articles, reasoning_logs, reports, settings, categories). Each company gets its own `compliance-vault.db` file. Schema versioning via `settings` table with migration support in `init.ts`. Article compliance uses a 4-state model: `is_compliant` is DB boolean (0/1/null) mapped to business logic `true/false/null`, with `not_applicable` stored as `null` + `judgment_method = 'not_applicable'` to distinguish from "not yet assessed" (`src/db/articles.ts`).
- **Multi-company** (`src/main/configManager.ts`): Config in `{userData}/companies.json`, atomic write (tmp + rename), company switching closes/reopens DB. Supports startup recovery, data scanning, and integrity validation.
- **EHS Classification** (`src/services/classifier.ts`): Keyword-frequency based auto-classification into EHS categories (安全类/环保类/职业健康类). Categories stored in `categories` table with seed data in `src/db/init.ts`.
- **AI Reasoning** (`src/reasoning/ReasoningEngine.ts`): Local mode uses ONNX `all-MiniLM-L6-v2` embeddings (model at `models/all-MiniLM-L6-v2/model.onnx`) + rule-based strictness scoring (modal verbs, quantitative thresholds, scope breadth). API mode calls Anthropic/OpenAI. Embedding cache: LRU with 500 entry limit.
- **Knowledge Graph** (`src/store/graphStore.ts` + `RightPanel.tsx`): Keyword-based "gravity search" with 40 built-in EHS keywords; users can customize the keyword list (persisted). The RightPanel displays matched articles based on keyword detection from the currently selected article. Note: `src/components/graph/` directory exists but is currently empty — the force-directed graph visualization (`react-force-graph-2d`) may not be actively used.
- **Excel Export** (`src/main/excelExporter.ts`): ExcelJS-based export with 3 modes — single file clauses, inventory summary, file-with-clauses. Branded styling with compliance status color coding.
- **Vault Sync** (`src/main/vaultSync.ts`): Syncs regulation files to external Vault directory as .md files.
- **IPC** (`src/ipc/ipcTypes.ts`): Channel constants and types for all renderer↔main communication. All IPC handlers wrapped in `guardDB()` and `wrapIpcHandler()` (`src/main/ipcWrapper.ts`) which returns `{ success, data/error }` consistently. `AppError` has typed codes: `DB_NOT_READY`, `FILE_NOT_FOUND`, `INVALID_PARAMS`, `PERMISSION_DENIED`, `USER_CANCELED`.
- **File Parsing** (`src/renderer/utils/fileParser.ts`): PDF via pdfjs-dist, DOCX via mammoth, OCR fallback via tesseract.js. Extracts regulatory metadata from document text using Chinese regulatory document regex patterns.
- **Report Generator** (`src/templates/reportGenerator.ts`): Two Markdown formats — single regulation (7-section structure) and enterprise-wide (category-grouped, traffic-light status: green ≥90%, yellow ≥70%, red <70%).

### State Management (Zustand)

8 stores: `regulationStore` (core data, LRU-cached to 3 files, categories, incremental stats), `companyStore` (startup recovery, cross-store coordination), `settingsStore`, `themeStore` (persisted), `uiStore` (persisted, tab navigation, module switching), `graphStore` (keyword-based relationship search), `uploadStore` (upload workflow state).

Cross-store coordination: stores import each other dynamically (`await import('./uiStore')`) to avoid circular dependencies. All IPC calls go through `window.electronAPI` with a safe getter `getAPI()`. On company switch, `companyStore` resets `regulationStore` and reloads.

The app has two functional modules switchable via `uiStore.activeModule`: `compliance` (default) and `risk_control` (risk grading). The `RiskControlModule.tsx` exports `RiskLeftPanel`, `RiskCenterPanel`, `RiskRightPanel` for the risk control module.

### Styling

Tailwind CSS 3.4 with CSS custom properties for theming (`src/renderer/index.css`). Dark mode is default. Brand accents use Anthropic warm-tone gradients (`--brand-amber: #d97757`, `--brand-pink: #c75c3f`). Inter font for UI, JetBrains Mono for code.

## Conventions

- **TypeScript**: `strict: false` in tsconfig — type errors won't block compilation. Be extra careful with null checks and type assertions.
- **Language**: UI strings and code comments are in Simplified Chinese.
- **Module system**: `package.json` has `"type": "commonjs"` — the Node/Electron side is CommonJS, not ESM. Renderer is bundled by Vite (ESM internally).
- **Path alias**: `@/` maps to `src/` (configured in tsconfig and vite).
- **Native modules**: `better-sqlite3`, `onnxruntime-node`, `electron-log`, `fs-extra`, `archiver`, `extract-zip`, `exceljs` are externalized in vite config — do not bundle them.
- **Testing**: Vitest 4 + jsdom. Setup file at `src/test/setup.ts` mocks `window.electronAPI`. Test files follow `src/**/*.{test,spec}.{ts,tsx}`. Vitest config is embedded in `vite.config.ts` (the `test` field), not a separate file. Test descriptions use Simplified Chinese. Existing tests: `themeStore.test.ts`, `useDebounce.test.ts`, `ErrorBoundary.test.tsx`.
- **Lazy loading**: `RightPanel` and `SettingsDialog` use `React.lazy` + `Suspense`.
- **LeftPanel decomposition**: `LeftPanel.tsx` delegates to sub-components in `src/components/leftpanel/`: BrandHeader, TabSwitcher, RegulationToolbar, SearchAndFilter, ReportsToolbar, RegulationList, ReportList, CompanySwitcher, StatusBar, FileContextMenu, DragOverlay.
- **Virtual scrolling**: Article lists use `react-window` for datasets >20 items.
- **Keyboard shortcuts**: Ctrl+B (toggle left panel), Ctrl+Shift+B (toggle right panel), Ctrl+, (settings).
- **Security**: Path validation in main process restricts file access to `userData`, `documents`, and `temp` directories. Path traversal (`..`) is blocked.
- **IDs**: All entity IDs use `crypto.randomUUID()` (UUID v4).

## Data Flow

1. User uploads PDF/DOCX → `fileParser.ts` extracts text (OCR fallback via tesseract.js) → `classifier.ts` auto-classifies → IPC to main process
2. Main process stores in SQLite (`regulation_files` + `articles` tables with category info)
3. Renderer fetches articles via IPC → Zustand store → UI (optimistic updates — UI updates immediately without waiting for IPC response)
4. AI reasoning: local ONNX inference or API call → results stored in `reasoning_logs`
5. Reports generated as Markdown via `src/templates/reportGenerator.ts`

Upload orchestration is handled by `useFileUpload` hook (`src/hooks/useFileUpload.ts`), which manages the full pipeline with stage-based progress tracking: parsing → ocr → identifying → classifying → saving → reasoning → done.

## EHS Classification System

The app auto-classifies regulation files into EHS categories during upload:
- **一级分类**: 安全类、环保类、职业健康类
- **二级分类**: 特种设备类、消防类 (under 安全类)
- **Algorithm**: Keyword frequency with weighted scoring (title 3x, first 1000 chars 2x, body 1x)
- **Manual override**: Users can manually change classification via FileInfoEditDialog
- **Key files**: `src/services/classifier.ts`, `src/db/init.ts` (seed data), `src/components/CategoryBadge.tsx`

## App Startup Flow

The app has 3 startup states managed by `companyStore`:
1. **first_time**: No company config → shows `CompanySetupWizard`
2. **company_selection**: Multiple valid companies → shows `CompanySelectionScreen` (selection mode)
3. **config_recovery**: No valid companies but data found → shows `CompanySelectionScreen` (recovery mode)

After company is established, `MainLayout` renders with 3 resizable panels (LeftPanel, CenterPanel, RightPanel) using `react-resizable-panels`.
