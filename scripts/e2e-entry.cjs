const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { app, dialog } = require('electron');

const expectedUserData = process.env.COMPLIANCE_VAULT_TEST_USER_DATA;
if (!expectedUserData) {
  throw new Error('COMPLIANCE_VAULT_TEST_USER_DATA is required for the isolated E2E entry');
}

process.env.COMPLIANCE_VAULT_TEST_MODE = '1';
const resolvedUserData = path.resolve(expectedUserData);
const relativeToTemp = path.relative(path.resolve(os.tmpdir()), resolvedUserData);
if (!relativeToTemp || relativeToTemp === '..' || relativeToTemp.startsWith(`..${path.sep}`) || path.isAbsolute(relativeToTemp)) {
  throw new Error(`E2E userData must be inside the OS temp directory, received ${resolvedUserData}`);
}
app.setPath('userData', resolvedUserData);

const actualUserData = path.resolve(app.getPath('userData'));
if (actualUserData !== resolvedUserData) {
  throw new Error(`E2E userData isolation failed: expected ${resolvedUserData}, got ${actualUserData}`);
}

console.log(`E2E harness userData=${actualUserData}`);

// Native dialogs remain native in production. The E2E runner may opt into a
// file-backed queue whose paths are restricted to its unique temporary root.
const dialogQueuePath = process.env.COMPLIANCE_VAULT_E2E_DIALOG_QUEUE;
if (dialogQueuePath) {
  const queuePath = path.resolve(dialogQueuePath);
  const queueRelative = path.relative(actualUserData, queuePath);
  if (!queueRelative || queueRelative === '..' || queueRelative.startsWith(`..${path.sep}`) || path.isAbsolute(queueRelative)) {
    throw new Error(`E2E dialog queue must be inside isolated userData: ${queuePath}`);
  }
  if (!fs.existsSync(queuePath)) fs.writeFileSync(queuePath, JSON.stringify({ save: [], open: [], message: [] }));

  const consume = (kind, fallback) => {
    const raw = JSON.parse(fs.readFileSync(queuePath, 'utf8'));
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw[kind])) throw new Error(`Invalid E2E dialog queue: ${kind}`);
    const item = raw[kind].shift();
    fs.writeFileSync(queuePath, JSON.stringify(raw));
    return item === undefined ? fallback : item;
  };
  const assertQueuePath = candidate => {
    if (typeof candidate !== 'string' || !path.isAbsolute(candidate)) throw new Error('E2E dialog path must be absolute');
    const resolved = path.resolve(candidate);
    const relative = path.relative(actualUserData, resolved);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error(`E2E dialog path must stay inside isolated userData: ${resolved}`);
    }
    return resolved;
  };

  dialog.showSaveDialog = async (...args) => {
    const result = consume('save', { canceled: true });
    if (result.canceled === false) result.filePath = assertQueuePath(result.filePath);
    return result;
  };
  dialog.showOpenDialog = async (...args) => {
    const result = consume('open', { canceled: true, filePaths: [] });
    if (result.canceled === false) result.filePaths = (result.filePaths || []).map(assertQueuePath);
    return result;
  };
  dialog.showMessageBox = async (...args) => {
    const result = consume('message', { response: 1, checkboxChecked: false });
    if (!Number.isInteger(result.response) || result.response < 0) throw new Error('Invalid E2E message-box response');
    return result;
  };
  console.log('E2E native dialog stubs enabled from isolated userData queue');
}

// 必须在 app.setPath 后才加载项目入口，避免 configManager 读取真实 userData。
require(path.resolve(__dirname, '..', 'dist', 'main.js'));
