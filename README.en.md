# EHS AI Copilot

**A local EHS workspace for enterprise safety, environment, and health management.** Regulations, article assessments, version review, risk classification, corrective actions, hazardous-work permits, and safety training stay in one company library. The interface switches between Simplified Chinese and English.

[简体中文](README.md) · [v1.1.3 installer](https://github.com/skyverse-han/EHS-AI-Copilot/releases/tag/v1.1.3) · [Quick start](#quick-start) · [Capabilities](#capabilities) · [Data and backup](#data-and-backup) · [Development](#development)

EHS AI Copilot is an Electron, React, TypeScript, and SQLite desktop app. People confirm regulation intake, accept suggestions, verify corrective actions, and review work permits on the desktop. Each company has its own records. Intake, offline OCR, search, manual assessment, version comparison, and report export run locally. External AI is optional and is turned on in Settings.

The published 1.1.3 installer still carries the earlier product title. The current source uses the name **EHS AI Copilot** and includes the language switch.

## Quick start

### Windows install

[Download the 1.1.3 Windows x64 installer](https://github.com/skyverse-han/EHS-AI-Copilot/releases/download/v1.1.3/ComplianceVault-1.1.3-Windows-x64-Setup.exe)

The package is an NSIS `.exe` for Windows x64 and installs for the current user. After installation, open **EHS management system** from the Start menu. Create a company on first launch, or select an existing one.

- The installer is not Authenticode-signed.
- The file name is still ComplianceVault 1.1.3. Size and SHA-256 are on that GitHub Release.

### Run from source

The source is verified mainly on Windows, with Node.js 24.15.0 and the Electron 44.4.5 version locked by this repository.

```powershell
git clone https://github.com/skyverse-han/EHS-AI-Copilot.git
cd EHS-AI-Copilot
npm ci
npm run dev
```

`npm run dev` starts Vite and Electron. Regulation import, the database, file dialogs, and local OCR run in the main process. The product name at the top left opens the module menu. On a narrow window, Navigation, Workspace, and Details switch the panels.

1. In **Regulatory compliance**, import a PDF or DOCX. Open the import task, check the draft against the source, then commit it to the library.
2. Assess articles manually, or review AI candidates. Attach evidence to an article. A noncompliant article can start a corrective action.
3. When a regulation is revised, link the old and new files under **Regulation versions** and review the differences. Reports use the version that applies on the chosen business date.
4. Open **Risk classification and control**, **Hazardous work permits**, or **Safety training** from the module menu.
5. Choose Simplified Chinese or English under **Settings → General → Display language**. The change applies immediately and is saved on this computer, not in a company database.

![English settings: appearance, display language, data path, and confidence threshold](docs/screenshots/settings-language-en.png)

## Capabilities

### Regulations, search, and assessment

- The library accepts upload, drag and drop, multi-file import, EHS categories, search, and metadata edits. Categories cover safety, environment, and occupational health. At 40 files or more, the list draws only the visible cards. Select-all and batch actions still apply to every file.
- Import tasks keep the original file and a review draft. Digital PDFs yield text, scanned PDFs use the bundled Chinese and English OCR models, and DOCX files yield paragraphs. A regulation becomes official only after confirmation.
- Search covers article text, numbers, titles, and regulation names, and can open the matching article.
- Assessment has four states: compliant, noncompliant, not applicable, and pending review. Articles can be assessed one by one or in a batch.
- The right panel finds related articles from keywords. The search scope and ranking are unchanged. The panel receives only the opening excerpt, and choosing a result still opens the full article. An AI candidate becomes an assessment only after a person accepts it.

![Simplified Chinese workspace: regulation files, upload, and category filters](docs/screenshots/workspace-zh.png)

### Versions, reports, and language

1. Link an old and a new version, then review added, removed, changed, and unmatched articles.
2. Reports, risk candidates, and training sources share the same date-range rules.
3. The app can build a single-regulation report and a company-wide report, and export Markdown.
4. After a language change, buttons, categories, standard work types, statuses, and help text follow that language. Company names, people, phone numbers, and saved free text stay as entered.

### Risk classification and control

The risk workspace moves through the company profile, work activities, hazard identification and risk assessment, control measures, and inspection checklists. Assessments keep the saved LEC values. An inspection finding or a noncompliant article can open a corrective-action order. An order can be started, submitted for verification, returned, and closed. Closing an order does not change the article assessment.

![English risk workspace: company profile step and risk information](docs/screenshots/risk-en.png)

### Hazardous work permits

The module keeps applications, standard work types, people, certificates, zones, and equipment. Standard types include hot work, confined space entry, work at height, lifting, temporary electrical work, excavation, blanking, and road closure, each with a risk-level description. A permit can move through draft, submit, approve or reject, start, suspend, resume, cancel, and close. Certificate validity must cover the whole job window.

![English work types: standard hazardous jobs and their risk levels](docs/screenshots/permit-types-en.png)

### Safety training

Create a training task in the training module, or start one from a risk item or a corrective-action order. The form covers topic, audience, duration, industry, and emphasis. Five stages follow: needs analysis, regulation sources, outline, chapter generation, and export. The export package can include an editable PowerPoint deck, a script, and a question bank. Generation uses the model service when it is enabled.

![English training form: topic, audience, duration, and industry](docs/screenshots/training-en.png)

These screenshots come from an isolated trial company started from the current source. They do not contain production records.

## Data and backup

- **Company isolation.** Each company has its own SQLite database and data directory. Switching companies reloads that company’s records. A late response cannot write into another company. The next time an existing company database opens, the app adds an index used for article counts. Compliance rates and the database version stay the same. The first open of a large library may pause once while that index is built.
- **Backup.** Settings can export the current company as a ZIP of the database, original regulation files, and related records. Keep a separate backup before restore. Model credentials are removed from the backup and must be entered again.
- **API.** Settings can use Anthropic, OpenAI, Gemini, DeepSeek, Qwen, GLM, Kimi, MiniMax, MiMo, or a custom endpoint, and can test the connection.
- **Interface.** Dark and light themes are available, as are Simplified Chinese and English. `Ctrl+B` and `Ctrl+Shift+B` toggle the side panels. `Ctrl+,` opens Settings.

## Development

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Vite and the Electron window. |
| `npm run typecheck` | Typecheck the application. |
| `npm run typecheck:contracts` | Strictly check the IPC contracts. |
| `npm run test:run` | Run Vitest once. |
| `npm run build:app` | Build `dist/` for Electron end-to-end checks. |
| `npm run build` | Build the app and the installer. |

```text
Electron renderer / React / Zustand
          │
          ▼
preload / contextBridge
          │
          ▼
Electron main process / company session / SQLite
```

See [AGENTS.md](AGENTS.md) for maintainer notes and the [upgrade roadmap](docs/upgrade-roadmap.md) for sequencing.
