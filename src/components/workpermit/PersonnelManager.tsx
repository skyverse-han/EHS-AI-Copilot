import { translate, translateValue } from '@/i18n/translate';
import { Presence } from '../ui/Presence';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { toast } from '../ui/Toast';
import { useBusinessOperation } from '../ui/useBusinessOperation';
import React, { useState } from 'react';
import { useLocaleStore } from '../../store/localeStore';
import { useWorkPermitStore } from '../../store/workPermitStore';
import { captureCompanySession, isCompanySessionCurrent } from '../../renderer/api/companySession';
import type { SessionToken } from '../../renderer/api/companySession';
import type { PersonnelRole } from '../../types';

interface PersonnelManagerProps {
  permitId: string;
  selection: number;
  isEditing?: boolean;
  disabled?: boolean;
}

const emptyPerson = { name: '', employeeId: '', phone: '', role: '作业人员' as PersonnelRole };
const emptyCertificate = { certificateType: '', certificateNumber: '', issueDate: '', expiryDate: '', issuingAuthority: '' };

function localDate(value: number) {
  if (!Number.isFinite(value)) return '';
  const date = new Date(value);
  return new Date(value - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

const PersonnelManager: React.FC<PersonnelManagerProps> = ({ permitId, selection, isEditing = false, disabled = false }) => {
  const {
    personnel,
    currentPermit,
    importPersonnel,
    exportPersonnel,
    addPersonnel,
    updatePersonnel,
    deletePersonnel,
    addCertificate,
    updateCertificate,
    deleteCertificate,
    validateCertificates,
  } = useWorkPermitStore();

  const feedback = useBusinessOperation(() => useWorkPermitStore.getState().selection === selection);
  const run: typeof feedback.run = (operation, failureLabel) => {
    if (disabled || useWorkPermitStore.getState().isOperating) return Promise.resolve();
    return feedback.run(operation, failureLabel);
  };
  const [deleteTarget, setDeleteTarget] = useState<{ kind: 'person' | 'certificate'; id: string; session: SessionToken } | null>(null);
  const activeDeleteTarget = deleteTarget && isCompanySessionCurrent(deleteTarget.session) ? deleteTarget : null;
  const [editingPerson, setEditingPerson] = useState<string | null>(null);
  const [editingCert, setEditingCert] = useState<string | null>(null);
  const [showAddPerson, setShowAddPerson] = useState(false);
  const [showAddCert, setShowAddCert] = useState<string | null>(null);
  const [validation, setValidation] = useState<{ revision: number; valid: boolean; issues: string[] } | null>(null);
  const validationResult = validation?.revision === currentPermit?.revision ? validation : null;
  const [newPerson, setNewPerson] = useState(emptyPerson);
  const [newCert, setNewCert] = useState(emptyCertificate);

  const handleAddPerson = async (isCurrent: () => boolean) => {
    if (!newPerson.name.trim()) return;
    if (editingPerson) await updatePersonnel(editingPerson, newPerson);
    else await addPersonnel(permitId, newPerson);
    if (!isCurrent()) return;
    toast(translate('作业人员已保存'), 'success');
    setEditingPerson(null);
    setNewPerson(emptyPerson);
    setShowAddPerson(false);
  };

  const handleAddCertificate = async (personnelId: string, isCurrent: () => boolean) => {
    if (!newCert.certificateType) return;
    const data = {
      certificateType: newCert.certificateType,
      certificateNumber: newCert.certificateNumber,
      issueDate: newCert.issueDate ? new Date(newCert.issueDate + 'T00:00:00').getTime() : null,
      expiryDate: newCert.expiryDate ? new Date(newCert.expiryDate + 'T00:00:00').getTime() : null,
      issuingAuthority: newCert.issuingAuthority,
    };
    if (editingCert) await updateCertificate(editingCert, data);
    else await addCertificate(personnelId, data);
    if (!isCurrent()) return;
    toast(translate('资质证书已保存'), 'success');
    setEditingCert(null);
    setNewCert(emptyCertificate);
    setShowAddCert(null);
  };

  const handleDelete = () => {
    if (!activeDeleteTarget || !isCompanySessionCurrent(activeDeleteTarget.session) || disabled || feedback.busy) return;
    const { kind, id } = activeDeleteTarget;
    setDeleteTarget(null);
    void run(() => kind === 'person' ? deletePersonnel(id) : deleteCertificate(id), translate('删除失败'));
  };

  const handleValidate = async (isCurrent: () => boolean) => {
    setValidation(null);
    const result = await validateCertificates(permitId);
    if (isCurrent()) setValidation({ ...result, revision: currentPermit.revision });
  };

  const handleImport = async (isCurrent: () => boolean) => {
    const summary = await importPersonnel(permitId);
    if (summary && isCurrent()) {
      toast(useLocaleStore.getState().language === 'en'
        ? `Import complete: ${summary.addedPersonnel} people added, ${summary.addedCertificates} certificates added, ${summary.skippedDuplicates} duplicates skipped`
        : `导入成功：新增人员 ${summary.addedPersonnel}，证书 ${summary.addedCertificates}，重复 ${summary.skippedDuplicates}`, 'success');
    }
  };

  const handleExport = async (isCurrent: () => boolean) => {
    const path = await exportPersonnel(permitId);
    if (path && isCurrent()) toast(translate(`已导出：${path}`), 'success');
  };

  const getRoleBadgeClass = (role: PersonnelRole) => {
    switch (role) {
      case '负责人': return 'bg-red-500/10 text-red-400';
      case '监护人': return 'bg-yellow-500/10 text-yellow-400';
      case '作业人员': return 'bg-blue-500/10 text-blue-400';
      default: return 'bg-gray-500/10 text-gray-400';
    }
  };

  return (
    <fieldset disabled={disabled || feedback.busy} className="space-y-4">
      <p className="break-words text-xs leading-relaxed text-text-muted">{translate("软件要求证书类型匹配“")}{translateValue(currentPermit?.workTypeName || '')}{translate("”，覆盖已保存的计划")} {currentPermit && new Date(currentPermit.workStartTime).toLocaleString()} {translate("至")} {currentPermit && new Date(currentPermit.workEndTime).toLocaleString()}{translate("（包含到期日）。仅检查录入资料，不认证证书真实性。")}</p>
      <p className="text-xs text-text-muted">{translate("XLSX 工作表“人员与资质”：姓名、工号、电话、角色、证书类型、证书编号、发证日期、到期日期、发证机关。日期 YYYY-MM-DD，一人多证多行；相同工号或姓名+电话+角色合并，相同证书幂等导入，冲突整批拒绝。")}</p>
      {feedback.error && <p role="alert" className="motion-feedback text-sm text-danger">{feedback.error}</p>}
      <ConfirmDialog open={!!activeDeleteTarget} title={activeDeleteTarget?.kind === 'person' ? translate('删除作业人员') : translate('删除资质证书')}
        message={activeDeleteTarget?.kind === 'person' ? translate('确定要删除此人员吗？相关的资质证书也会被删除。') : translate('确定要删除此证书吗？')}
        confirmText={translate('删除')} onCancel={() => setDeleteTarget(null)} onConfirm={handleDelete} />
      <div className="flex gap-2">
        {isEditing && <button onClick={() => run(handleImport)} className="p-2 bg-bg-card rounded text-text-primary">{translate("导入 XLSX")}</button>}
        <button onClick={() => run(handleExport)} className="p-2 bg-bg-card rounded text-text-primary">{translate("导出 XLSX")}</button>
      </div>
      {/* 操作栏 */}
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium text-text-heading">
          {translate('作业人员')} ({personnel.length})
        </h3>
        <div className="flex items-center gap-2">
          <button
            onClick={() => run(handleValidate)}
            className="px-3 py-1.5 text-xs bg-bg-card text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded-lg transition-colors"
          >
            {translate("验证资质")}
          </button>
          {isEditing && (
            <button
              onClick={() => { setEditingPerson(null); setNewPerson(emptyPerson); setShowAddPerson(true); }}
              className="px-3 py-1.5 text-xs bg-accent-primary text-white hover:bg-accent-primary/90 rounded-lg transition-colors"
            >
              {translate('+ 添加人员')}
            </button>
          )}
        </div>
      </div>

      {/* 验证结果 */}
      {validationResult && (
        <div className={`p-3 rounded-lg text-sm ${
          validationResult.valid
            ? 'bg-green-500/10 text-green-400'
            : 'bg-red-500/10 text-red-400'
        }`}>
          {validationResult.valid ? (
            <p>{translate("✓ 所有人员资质验证通过")}</p>
          ) : (
            <div>
              <p className="font-medium mb-1">{translate("资质验证未通过：")}</p>
              <ul className="list-disc list-inside space-y-1">
                {validationResult.issues.map((issue, i) => (
                  <li key={i}>{issue}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* 添加人员表单 */}
      <Presence show={isEditing && showAddPerson} className="p-4 bg-bg-card rounded-xl border border-border">
        <h4 className="text-sm font-medium text-text-heading mb-3">{editingPerson ? translate('编辑人员') : translate('添加人员')}</h4>
        <div className="grid grid-cols-2 gap-3 mb-3">
          <input
            type="text"
            placeholder={translate("姓名 *")}
            value={newPerson.name}
            onChange={e => setNewPerson(prev => ({ ...prev, name: e.target.value }))}
            className="px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
          />
          <input
            type="text"
            placeholder={translate("工号")}
            value={newPerson.employeeId}
            onChange={e => setNewPerson(prev => ({ ...prev, employeeId: e.target.value }))}
            className="px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
          />
          <input
            type="text"
            placeholder={translate("联系电话")}
            value={newPerson.phone}
            onChange={e => setNewPerson(prev => ({ ...prev, phone: e.target.value }))}
            className="px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
          />
          <select
            value={newPerson.role}
            onChange={e => setNewPerson(prev => ({ ...prev, role: e.target.value as PersonnelRole }))}
            className="px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary text-sm"
          >
            <option value="负责人">{translate("负责人")}</option>
            <option value="监护人">{translate("监护人")}</option>
            <option value="作业人员">{translate("作业人员")}</option>
          </select>
        </div>
        <div className="flex justify-end gap-2">
          <button
            onClick={() => setShowAddPerson(false)}
            className="px-3 py-1.5 text-sm text-text-secondary hover:text-text-primary"
          >
            {translate("取消")}
          </button>
          <button
            onClick={() => run(handleAddPerson)}
            disabled={!newPerson.name.trim()}
            className="px-3 py-1.5 text-sm bg-accent-primary text-white rounded-lg disabled:opacity-50"
          >
            {editingPerson ? translate('保存') : translate('添加')}
          </button>
        </div>
      </Presence>

      {/* 人员列表 */}
      {personnel.length === 0 ? (
        <div className="text-center py-8 text-text-muted text-sm">
          {translate("暂无作业人员")}
        </div>
      ) : (
        <div className="space-y-3">
          {personnel.map(person => (
            <div key={person.id} className="p-4 bg-bg-card rounded-xl">
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-text-heading">{person.name}</span>
                  <span className={`max-w-full break-words text-xs px-2 py-0.5 rounded-full leading-tight ${getRoleBadgeClass(person.role)}`}>
                    {translate(person.role)}
                  </span>
                </div>
                {isEditing && <button className="text-xs text-accent-primary" onClick={() => { setEditingPerson(person.id); setNewPerson({name: person.name, employeeId: person.employeeId || '', phone: person.phone || '', role: person.role}); setShowAddPerson(true); }}>{translate("编辑人员")}</button>}
                {isEditing && (
                  <button
                    aria-label={translate(`删除人员 ${person.name}`)} onClick={() => setDeleteTarget({ kind: 'person', id: person.id, session: captureCompanySession() })}
                    className="text-text-muted hover:text-red-400 transition-colors"
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M3 6h18M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/>
                    </svg>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-4 text-xs text-text-muted mb-3">
                {person.employeeId && <span>{translate("工号:")} {person.employeeId}</span>}
                {person.phone && <span>{translate("电话:")} {person.phone}</span>}
              </div>

              {/* 资质证书 */}
              <div className="mt-3 pt-3 border-t border-border">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-medium text-text-muted">{translate("资质证书")}</span>
                  {isEditing && (
                    <button
                      onClick={() => { setEditingCert(null); setNewCert(emptyCertificate); setShowAddCert(person.id); }}
                      className="text-xs text-accent-primary hover:text-accent-primary/80"
                    >
                      {translate('+ 添加证书')}
                    </button>
                  )}
                </div>

                {/* 添加证书表单 */}
                <Presence show={isEditing && showAddCert === person.id} className="p-3 bg-bg-darkest rounded-lg mb-2">
                  <div className="grid grid-cols-2 gap-2 mb-2">
                    <input
                      type="text"
                      placeholder={translate("证书类型 *")}
                      value={newCert.certificateType}
                      onChange={e => setNewCert(prev => ({ ...prev, certificateType: e.target.value }))}
                      className="px-2 py-1.5 bg-bg-card border border-border rounded text-text-primary text-xs"
                    />
                    <input
                      type="text"
                      placeholder={translate("证书编号")}
                      value={newCert.certificateNumber}
                      onChange={e => setNewCert(prev => ({ ...prev, certificateNumber: e.target.value }))}
                      className="px-2 py-1.5 bg-bg-card border border-border rounded text-text-primary text-xs"
                    />
                    <input
                      type="date"
                      aria-label={translate("发证日期")}
                      value={newCert.issueDate}
                      onChange={e => setNewCert(prev => ({ ...prev, issueDate: e.target.value }))}
                      className="px-2 py-1.5 bg-bg-card border border-border rounded text-text-primary text-xs"
                    />
                    <input
                      type="date"
                      aria-label={translate("到期日期")}
                      value={newCert.expiryDate}
                      onChange={e => setNewCert(prev => ({ ...prev, expiryDate: e.target.value }))}
                      className="px-2 py-1.5 bg-bg-card border border-border rounded text-text-primary text-xs"
                    />
                  </div>
                  <input
                    type="text"
                    placeholder={translate("发证机关")}
                    value={newCert.issuingAuthority}
                    onChange={e => setNewCert(prev => ({ ...prev, issuingAuthority: e.target.value }))}
                    className="w-full px-2 py-1.5 bg-bg-card border border-border rounded text-text-primary text-xs mb-2"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      onClick={() => setShowAddCert(null)}
                      className="px-2 py-1 text-xs text-text-secondary"
                    >
                      {translate("取消")}
                    </button>
                    <button
                      onClick={() => run(isCurrent => handleAddCertificate(person.id, isCurrent))}
                      disabled={!newCert.certificateType.trim()}
                      className="px-2 py-1 text-xs bg-accent-primary text-white rounded disabled:opacity-50"
                    >
                      {editingCert ? translate('保存') : translate('添加')}
                    </button>
                  </div>
                </Presence>

                {/* 证书列表 */}
                {person.certificates && person.certificates.length > 0 ? (
                  <div className="space-y-2">
                    {person.certificates.map(cert => (
                      <div key={cert.id} className="flex items-center justify-between p-2 bg-bg-darkest rounded-lg">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-medium text-text-primary">
                              {cert.certificateType}
                            </span>
                            
                          </div>
                          <div className="text-xs text-text-muted mt-1">
                            {cert.certificateNumber && <span>{translate("编号:")} {cert.certificateNumber} · </span>}
                            {Number.isFinite(cert.expiryDate) && (
                              <span>
                                {translate('有效期至:')} {localDate(cert.expiryDate)}
                              </span>
                            )}
                          </div>
                        </div>
                        {isEditing && <button className="text-xs text-accent-primary" onClick={() => { setEditingCert(cert.id); setNewCert({certificateType:cert.certificateType, certificateNumber:cert.certificateNumber || '',issueDate:localDate(cert.issueDate),expiryDate:localDate(cert.expiryDate),issuingAuthority:cert.issuingAuthority || ''}); setShowAddCert(person.id); }}>{translate("编辑证书")}</button>}
                        {isEditing && (
                          <button
                            aria-label={translate(`删除证书 ${cert.certificateType}`)} onClick={() => setDeleteTarget({ kind: 'certificate', id: cert.id, session: captureCompanySession() })}
                            className="text-text-muted hover:text-red-400"
                          >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                            </svg>
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-text-muted">{translate("暂无资质证书")}</p>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </fieldset>
  );
};

export default PersonnelManager;
