# B grounded AI suggestions and report validation

Date: 2026-10-01

## Implemented behavior

- Grounded suggestions use the active company's full-database article search, retain real article IDs/text/state/source anchors, and persist a versioned provenance snapshot. API responses are unwrapped and schema-validated; string conclusions such as `"false"`, malformed JSON, invalid article/evidence IDs, missing enterprise facts, and provider failures produce a saved null suggestion for manual review. Provider calls in tests are mocked; no paid or real AI endpoint was called.
- Offline mode uses stable Chinese/English keyword retrieval only. It does not produce a compliance conclusion. The ONNX file alone is not treated as a ready model because the project lacks a verified matching tokenizer and pooling path; legacy embedding APIs fail with `MODEL_UNAVAILABLE`.
- Adoption goes only through the atomic DB transaction. The transaction checks current target/citation content hashes, citation final states, company evidence bytes and manual notes, then updates the article, audit log, and statistics together. Accepted provenance remains readable after adoption; pending saves cannot forge user-action audit fields. UI restore, rerun, adopt, and skip operations are fenced by company session, generation, and log ID, with conflicting buttons locked while an action is active.
- Markdown reports and Excel use `calculateComplianceStats`/`getAssessmentStatus` for the same four states and rate. Source IDs/anchors, evidence IDs/names/hashes/manual notes, and unresolved suggestion details are traceable. Both formats state that suggestions are not final assessments and text retrieval is not a compliance probability. Attachments are not read by the report workflow; only their metadata and manual notes are shown.

## Main-process integration contract

`src/main/reportService.ts` exports:

```ts
buildComplianceReportSnapshot({
  companyId,
  type: 'single' | 'enterprise',
  regulationFileId?,
  fileIds?,
  enterpriseInfo,
}) // { type, title, content, files, articles, context }

buildComplianceExportSnapshot({ companyId, fileIds? }) // { files, articles, articlesByFileId, context }
```

Main's `generate-report` uses the report snapshot. Excel handlers pass the export snapshot's context and article rows to:

```ts
generateExcelBuffer(file, articles, context?)
generateInventoryExcel(files, context?)
generateFileWithClausesExcel(file, articles, context?)
generateAllFilesWithClausesExcel(filesWithArticles, context?)
```

The main IPC already exposes `getReasoningLogs(articleId?)`; per-article reads keep restoration from being truncated by the global log limit. Provider mode uses the existing `callApiReasoning(settings, prompt)` route. No new provider credential or network capability was added by this block.

## Validation evidence

The following command completed with exit code `0`: 8 files, 25 tests passed.

```powershell
npx vitest run --config vitest.config.ts src/reasoning/ReasoningEngine.test.ts src/services/reasoningService.test.ts src/db/reasoningLogs.test.ts src/main/reportService.test.ts src/main/excelExporter.test.ts src/main/modelService.test.ts src/hooks/useReasoningState.test.tsx src/components/reasoning/ReasoningControls.test.tsx
```

Coverage includes mocked good/bad provider output and IPC unwrapping, invalid IDs, blank evidence notes, full-company article lookup, local keyword mode, null-log persistence, save failures, actual SQLite adoption and accepted-log restoration/reporting, stale citation/evidence changes, delayed retry after adoption, action generation/log fencing, a real ExcelJS workbook read-back for all four states and matching counts/rate, and fail-closed model capability.

The following command completed with exit code `0` under strict contract checking:

```powershell
npm run typecheck:contracts
```

`npm run typecheck` was run during integration and returned exit code `1` at that point for two cross-owner errors (`src/main/main.ts:679` report row type widening and `src/store/documentImportStore.test.tsx:253` const assertion). The main and renderer owners subsequently reported fixing those errors. Per the coordinating agent's instruction, this block did not rerun whole-project typecheck/build; the root integration pass remains the final verification for those shared files.

## Operational limits

- Offline suggestions remain null/manual-review until a compatible tokenizer, model input mapping, and pooling path are verified together.
- API responses are validated and grounded to current company IDs, but real provider behavior was not exercised; all provider-facing tests use stubs.
- Evidence attachment bytes are integrity-checked during atomic adoption, but the AI/report prompt receives only attachment metadata and human-entered notes, never the PDF/DOCX/image contents.
