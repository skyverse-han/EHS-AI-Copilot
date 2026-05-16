# ComplianceVault 安全最佳实践审计报告

**审计日期:** 2026-05-16
**项目:** ComplianceVault — AI 法规合规智能体检系统
**技术栈:** Electron 28 + React 18 + TypeScript + SQLite (better-sqlite3) + Vite 5 + ONNX Runtime
**审计范围:** 全项目源码安全审查（主进程、渲染进程、预加载脚本、数据库层、构建配置）

---

## 执行摘要

ComplianceVault 在基础安全实践上表现良好：使用了参数化 SQL 查询、正确配置了 Electron 的 `contextIsolation: true` 和 `nodeIntegration: false`、未使用任何 `eval()`/`innerHTML`/`dangerouslySetInnerHTML` 等危险 API，且生产 HTML 包含 CSP 策略。

然而，审计发现了 **5 个高危漏洞**、**11 个中危漏洞** 和 **6 个低危问题**。最关键的风险集中在：**任意文件读写 IPC 处理器缺乏路径验证**（可导致完整系统入侵）、**API 密钥明文存储**、以及 **CDN 加载的 PDF.js Worker 缺乏完整性校验**。建议优先修复高危项。

---

## 高危发现 (Critical / High)

### SEC-HIGH-01: PDF.js Worker 从 CDN 加载且无完整性校验

- **规则:** REACT-SRI-001 / JS-SRI-001
- **位置:** [fileParser.ts](file:///d:/Trae%20Project/ComplianceVault/src/renderer/utils/fileParser.ts#L8)
- **证据:**
  ```typescript
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.0.379/pdf.worker.min.js';
  ```
- **影响:** 如果 CDN 被入侵或发生供应链攻击，恶意 JavaScript 将在渲染进程中执行，可窃取用户数据或利用 IPC 通道进行进一步攻击。
- **修复:** 将 PDF.js Worker 打包到本地，使用 `new URL('pdf.worker.min.js', import.meta.url)` 方式加载。如必须使用 CDN，添加 SRI 完整性校验。
- **缓解:** 在 CSP 中限制 `script-src` 仅允许 `self` 和特定 CDN 域名。

---

### SEC-HIGH-02: 测试文件缺少关键 webPreferences

- **规则:** Electron 安全最佳实践
- **位置:** [test-electron.js](file:///d:/Trae%20Project/ComplianceVault/test-electron.js#L7-L9)
- **证据:**
  ```javascript
  webPreferences: {
    preload: './src/preload/preload.js',
  },
  ```
- **影响:** 缺少显式的 `nodeIntegration: false`、`contextIsolation: true` 和 `sandbox: true`。虽然现代 Electron 默认值是安全的，但依赖默认值是脆弱的——如果此文件被用作模板或 Electron 默认值变更，可能引入漏洞。
- **修复:** 添加显式安全配置：
  ```javascript
  webPreferences: {
    preload: './src/preload/preload.js',
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
  },
  ```

---

### SEC-HIGH-03: API 密钥明文存储在 SQLite 数据库中

- **规则:** REACT-CONFIG-001 / JS-STORAGE-001
- **位置:**
  - [settings.ts:6](file:///d:/Trae%20Project/ComplianceVault/src/db/settings.ts#L6) — `apiKey: ''`
  - [settings.ts:32](file:///d:/Trae%20Project/ComplianceVault/src/db/settings.ts#L32) — `upsert.run(key, value)` 明文存储
  - [ReasoningEngine.ts:389](file:///d:/Trae%20Project/ComplianceVault/src/reasoning/ReasoningEngine.ts#L389) — `headers['x-api-key'] = apiKey`
- **影响:** 任何有文件系统访问权限的用户或程序都可以读取 API 密钥。结合数据库未加密（SEC-MED-03），风险进一步放大。
- **修复:** 使用操作系统密钥链存储 API 密钥。Electron 提供 `safeStorage` API 可加密敏感数据：
  ```typescript
  import { safeStorage } from 'electron';
  // 加密存储
  const encrypted = safeStorage.encryptString(apiKey);
  // 解密读取
  const decrypted = safeStorage.decryptString(encrypted);
  ```

---

### SEC-HIGH-04: 任意文件读写 IPC 处理器无路径验证

- **规则:** Electron 安全最佳实践 / 路径遍历防护
- **位置:** [main.ts:539-556](file:///d:/Trae%20Project/ComplianceVault/src/main/main.ts#L539-L556)
- **证据:**
  ```typescript
  ipcMain.handle('read-file', async (_, filePath: string) => {
    const content = await fs.readFile(filePath, 'utf-8');
    return { success: true, data: content };
  });

  ipcMain.handle('write-file', async (_, filePath: string, content: string) => {
    await fs.ensureDir(path.dirname(filePath));
    await fs.writeFile(filePath, content, 'utf-8');
    return { success: true };
  });
  ```
- **影响:** 如果渲染进程被入侵（例如通过 CDN 供应链攻击 SEC-HIGH-01），攻击者可以：读取系统上任何文件（SSH 密钥、浏览器 Cookie 等）；向任意位置写入文件（覆盖可执行文件、植入恶意文件）；`write-file` 甚至会自动创建目录。
- **修复:** 限制文件访问到特定允许目录：
  ```typescript
  const ALLOWED_DIRS = [app.getPath('userData'), app.getPath('documents')];

  function isPathAllowed(filePath: string): boolean {
    const resolved = path.resolve(filePath);
    return ALLOWED_DIRS.some(dir => resolved.startsWith(path.resolve(dir)));
  }
  ```

---

### SEC-HIGH-05: 通过 set-vault-path IPC 可创建任意目录

- **规则:** 路径遍历防护
- **位置:** [main.ts:591-599](file:///d:/Trae%20Project/ComplianceVault/src/main/main.ts#L591-L599)
- **证据:**
  ```typescript
  ipcMain.handle('set-vault-path', (_, vaultPath: string) => {
    settings.saveSettings({ vaultPath });
    fs.ensureDirSync(vaultPath);
    return { success: true };
  });
  ```
- **影响:** 渲染进程可将 Vault 路径设为文件系统上的任何目录，主进程会自动创建该目录。结合 Vault 同步功能，攻击者可在任意位置写入 Markdown 文件。
- **修复:** 验证路径在允许范围内（如 `app.getPath('userData')` 或用户文档目录下）。

---

## 中危发现 (Medium)

### SEC-MED-01: 文件解析前无大小或类型验证

- **位置:** [fileParser.ts:74-98](file:///d:/Trae%20Project/ComplianceVault/src/renderer/utils/fileParser.ts#L74-L98)
- **影响:** 恶意大文件可能导致内存耗尽；伪装扩展名的文件可能触发 pdfjs-dist 或 mammoth 的意外行为。
- **修复:** 添加文件大小限制（如 100MB）和 magic bytes 验证（PDF: `%PDF-`，DOCX: PK zip 签名）。

---

### SEC-MED-02: 报告生成器中 Markdown 注入

- **位置:** [reportGenerator.ts:29-63](file:///d:/Trae%20Project/ComplianceVault/src/templates/reportGenerator.ts#L29-L63)
- **影响:** 用户控制的字段（`regulationName`、`nonComplianceDetail.description` 等）直接插入 Markdown 字符串。如果生成的 Markdown 被渲染为 HTML，可能导致 XSS。
- **修复:** 在插入前转义 Markdown 特殊字符，或在显示侧使用严格 HTML 净化的 Markdown 渲染器。

---

### SEC-MED-03: 数据库未加密

- **位置:** [database.ts:27](file:///d:/Trae%20Project/ComplianceVault/src/db/database.ts#L27)
- **影响:** SQLite 数据库以明文存储，包含 API 密钥和企业合规数据。任何有文件系统访问权限的人均可读取。
- **修复:** 使用 `@aspect-build/sqlite-encrypt` 或 `sqlcipher` 加密数据库，或至少使用 Electron `safeStorage` 加密 API 密钥字段。

---

### SEC-MED-04: Vault 同步文件名清理不充分

- **位置:** [vaultSync.ts:140-146](file:///d:/Trae%20Project/ComplianceVault/src/main/vaultSync.ts#L140-L146)
- **影响:** 虽然移除了 `<>:"/\|?*`，但未防护 `..` 序列和 null 字节注入。
- **修复:** 使用 `path.basename()` 或更严格的白名单：`safeName.replace(/[^a-zA-Z0-9\u4e00-\u9fff\-_ ]/g, '_')`。

---

### SEC-MED-05: Vault 路径来自设置且未验证

- **位置:** [vaultSync.ts:125-126](file:///d:/Trae%20Project/ComplianceVault/src/main/vaultSync.ts#L125-L126)
- **影响:** 如果 `vaultPath` 被篡改，文件可能写入任意位置。
- **修复:** 在使用前验证 `vaultPath` 在允许范围内。

---

### SEC-MED-06: Vault 同步输出中的 Markdown 注入

- **位置:** [vaultSync.ts:17-122](file:///d:/Trae%20Project/ComplianceVault/src/main/vaultSync.ts#L17-L122)
- **影响:** 同 SEC-MED-02，用户控制的数据直接插入 Markdown 文件。

---

### SEC-MED-07: 用户提供的 basePath 无路径遍历验证

- **位置:** [configManager.ts:127-138](file:///d:/Trae%20Project/ComplianceVault/src/main/configManager.ts#L127-L138)
- **影响:** 恶意渲染进程可传入 `basePath: "C:\\Windows\\System32"`，导致在敏感位置创建目录和数据库文件。
- **修复:** 验证 `basePath` 在 `app.getPath('userData')` 下或用户文档目录下。

---

### SEC-MED-08: 生产构建未显式禁用 Source Map

- **位置:** [vite.config.ts](file:///d:/Trae%20Project/ComplianceVault/vite.config.ts)
- **影响:** 如果意外启用 Source Map，整个源代码将在生产构建中暴露。
- **修复:** 显式设置 `build.sourcemap: false`。

---

### SEC-MED-09: CSP 允许 'unsafe-inline' 脚本

- **位置:** [index.html:6](file:///d:/Trae%20Project/ComplianceVault/index.html#L6)
- **证据:** `script-src 'self' 'unsafe-inline'`
- **影响:** `unsafe-inline` 显著削弱了 CSP 对 XSS 的防护能力。攻击者注入的 `<script>` 标签不会被 CSP 阻止。
- **修复:** 移除 `script-src` 中的 `'unsafe-inline'`，改用 nonce 或 hash 策略。

---

### SEC-MED-10: CSP 允许连接到 localhost

- **位置:** [index.html:6](file:///d:/Trae%20Project/ComplianceVault/index.html#L6)
- **证据:** `connect-src 'self' ws: wss: http://localhost:*`
- **影响:** 生产环境中允许连接到 localhost，可能被利用访问本地服务。
- **修复:** 仅在开发模式中包含 `http://localhost:*`。

---

### SEC-MED-11: 开发 HTML 文件无 CSP

- **位置:** [renderer/index.html](file:///d:/Trae%20Project/ComplianceVault/src/renderer/index.html)
- **影响:** 开发期间渲染进程完全无 CSP 保护。
- **修复:** 在开发 HTML 中也添加 CSP 策略。

---

### SEC-MED-12: CSP 缺少 frame-src 指令

- **位置:** [index.html:6](file:///d:/Trae%20Project/ComplianceVault/index.html#L6)
- **影响:** 未显式设置 `frame-src 'none'`，可能允许 iframe 嵌入攻击。
- **修复:** 添加 `frame-src 'none'`。

---

### SEC-MED-13: 未注册 will-navigate / new-window 事件处理器

- **位置:** [main.ts](file:///d:/Trae%20Project/ComplianceVault/src/main/main.ts)
- **影响:** 被入侵的渲染进程可能导航到任意 URL。
- **修复:**
  ```typescript
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  ```

---

### SEC-MED-14: 导入数据覆盖数据库前无验证

- **位置:** [main.ts:645-672](file:///d:/Trae%20Project/ComplianceVault/src/main/main.ts#L645-L672)
- **影响:** 恶意 ZIP 文件可包含精心构造的 SQLite 数据库，包含触发器、视图或损坏数据。
- **修复:** 在替换当前数据库前验证导入数据库的结构（检查表和字段是否存在且正确）。

---

### SEC-MED-15: 开发模式下自动打开 DevTools

- **位置:** [main.ts:54-56](file:///d:/Trae%20Project/ComplianceVault/src/main/main.ts#L54-L56)
- **影响:** 如果应用以未打包方式在生产环境运行，DevTools 将可访问。
- **修复:** 当前 `app.isPackaged` 检查是正确的，但建议添加额外环境变量检查。

---

## 低危发现 (Low)

### SEC-LOW-01: 企业报告中的硬编码模拟数据

- **位置:** [reportGenerator.ts:130-157](file:///d:/Trae%20Project/ComplianceVault/src/templates/reportGenerator.ts#L130-L157)
- **影响:** 用户可能误认为模拟数据是真实统计。

### SEC-LOW-02: setDBPath 无输入验证

- **位置:** [database.ts:10-13](file:///d:/Trae%20Project/ComplianceVault/src/db/database.ts#L10-L13)
- **影响:** 如果传入不可信输入，可能在任意位置创建目录。

### SEC-LOW-03: 原子写入使用可预测的临时文件名

- **位置:** [configManager.ts:88-92](file:///d:/Trae%20Project/ComplianceVault/src/main/configManager.ts#L88-L92)
- **影响:** TOCTOU 竞态条件，本地攻击者可创建符号链接导致任意文件覆盖。
- **修复:** 使用 `crypto.randomUUID()` 生成不可预测的临时文件名。

### SEC-LOW-04: 公司 ID 使用弱随机数生成

- **位置:** [configManager.ts:139](file:///d:/Trae%20Project/ComplianceVault/src/main/configManager.ts#L139)
- **影响:** `Math.random()` 不是密码学安全的，ID 可被预测。
- **修复:** 使用 `crypto.randomUUID()`。

### SEC-LOW-05: 开发服务器无安全头

- **位置:** [vite.config.ts:48-50](file:///d:/Trae%20Project/ComplianceVault/vite.config.ts#L48-L50)
- **影响:** 开发服务器未设置安全响应头。

### SEC-LOW-06: 无 .env 文件，密钥存储在数据库中

- **影响:** 避免了将密钥提交到版本控制的风险，但引入了数据库加密问题（SEC-MED-03）。

---

## 正面安全实践

1. **参数化 SQL 查询** — 全项目使用 `better-sqlite3` 的 `.prepare().run()` 参数化查询，无 SQL 注入风险。
2. **Electron 安全配置** — 生产主进程正确设置 `contextIsolation: true` 和 `nodeIntegration: false`。
3. **无危险 API 使用** — 未使用 `eval()`、`new Function()`、`innerHTML`、`dangerouslySetInnerHTML`、`document.write()` 或字符串形式的 `setTimeout()`。
4. **CSP 策略存在** — 生产 HTML 包含 CSP（虽有改进空间）。
5. **原子文件写入** — configManager 使用写入临时文件再重命名的方式，确保配置文件不会损坏。

---

## 修复优先级建议

| 优先级 | 发现 ID | 描述 |
|--------|---------|------|
| P0 — 立即修复 | SEC-HIGH-04 | 任意文件读写 IPC — 添加路径白名单验证 |
| P0 — 立即修复 | SEC-HIGH-05 | 任意目录创建 IPC — 添加路径验证 |
| P0 — 立即修复 | SEC-HIGH-03 | API 密钥明文存储 — 使用 safeStorage 加密 |
| P1 — 尽快修复 | SEC-HIGH-01 | CDN 加载无 SRI — 本地打包 PDF.js Worker |
| P1 — 尽快修复 | SEC-MED-09 | CSP unsafe-inline — 改用 nonce/hash |
| P1 — 尽快修复 | SEC-MED-13 | 缺少导航限制 — 添加 will-navigate 处理 |
| P2 — 计划修复 | SEC-MED-07 | basePath 路径遍历 — 添加验证 |
| P2 — 计划修复 | SEC-MED-04 | 文件名清理不充分 — 加强白名单 |
| P2 — 计划修复 | SEC-MED-14 | 导入数据无验证 — 添加数据库结构校验 |
| P3 — 适时改进 | SEC-MED-03 | 数据库未加密 — 考虑 sqlcipher |
| P3 — 适时改进 | SEC-MED-02/06 | Markdown 注入 — 添加转义 |
| P3 — 适时改进 | 其余低危项 | 按需逐步改进 |
