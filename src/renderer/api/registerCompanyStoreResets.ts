import { resetRegulationStore } from '../../store/regulationStore';
import { resetUIStore } from '../../store/uiStore';
import { resetSettingsStore } from '../../store/settingsStore';
import { resetDocumentImportStore } from '../../store/documentImportStore';
import { resetGraphStore } from '../../store/graphStore';
import { resetRemediationStore } from '../../store/remediationStore';
import { resetSafetyTrainingStore } from '../../store/safetyTrainingStore';
import { resetDualPreventionStore } from '../../store/dualPreventionStore';
import { resetWorkPermitStore } from '../../store/workPermitStore';
import { resetUploadStore } from '../../store/uploadStore';
import { registerCompanyStoreReset } from './companySession';

/** 在 React 渲染前按固定顺序注册企业状态重置；重复调用按名称覆盖。 */
export function registerCompanyStoreResets(): void {
  registerCompanyStoreReset('regulation', resetRegulationStore);
  registerCompanyStoreReset('ui', resetUIStore);
  registerCompanyStoreReset('settings', resetSettingsStore);
  registerCompanyStoreReset('documentImport', resetDocumentImportStore);
  registerCompanyStoreReset('graph', resetGraphStore);
  registerCompanyStoreReset('remediation', resetRemediationStore);
  registerCompanyStoreReset('safetyTraining', resetSafetyTrainingStore);
  registerCompanyStoreReset('dualPrevention', resetDualPreventionStore);
  registerCompanyStoreReset('workPermit', resetWorkPermitStore);
  registerCompanyStoreReset('upload', resetUploadStore);
}
