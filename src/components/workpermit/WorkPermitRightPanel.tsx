import React, { useState, useEffect } from 'react';
import { useWorkPermitStore } from '../../store/workPermitStore';
import WorkPermitStatusBadge from './WorkPermitStatusBadge';

const WorkPermitRightPanel: React.FC = () => {
  const {
    currentPermit,
    aiReport,
    aiReportError,
    selection,
    loadAiReport,
  } = useWorkPermitStore();

  const [activeTab, setActiveTab] = useState<'overview' | 'weather' | 'crosswork' | 'personnel' | 'equipment' | 'report'>('overview');

  useEffect(() => {
    if (currentPermit?.aiReportId) {
      loadAiReport(currentPermit.aiReportId);
    }
  }, [currentPermit?.aiReportId, selection, loadAiReport]);

  const getRiskLevelColor = (level: string) => {
    switch (level) {
      case 'low': return 'text-green-400';
      case 'medium': return 'text-yellow-400';
      case 'high': return 'text-orange-400';
      case 'critical': return 'text-red-400';
      default: return 'text-text-muted';
    }
  };

  const getRiskLevelBg = (level: string) => {
    switch (level) {
      case 'low': return 'bg-green-500/10';
      case 'medium': return 'bg-yellow-500/10';
      case 'high': return 'bg-orange-500/10';
      case 'critical': return 'bg-red-500/10';
      default: return 'bg-bg-card';
    }
  };

  const getRiskLevelLabel = (level: string) => {
    switch (level) {
      case 'low': return '低风险';
      case 'medium': return '中风险';
      case 'high': return '高风险';
      case 'critical': return '极高风险';
      default: return '未知';
    }
  };

  if (!currentPermit) {
    return (
      <div className="h-full bg-bg-darkest flex flex-col select-none">
        <div className="px-4 pt-4 pb-3 border-b border-border">
          <h2 className="text-sm font-semibold text-text-heading">历史分析</h2>
        </div>
        <div className="flex-1 flex items-center justify-center px-4">
          <p className="text-xs text-text-muted text-center">选择左侧作业申请查看详情</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full bg-bg-darkest flex flex-col select-none">
      {/* 头部 */}
      <div className="px-4 pt-4 pb-3 border-b border-border">
        <h2 className="text-sm font-semibold text-text-heading mb-3">历史分析</h2>

        <div className="text-xs text-text-muted mb-3 space-y-2">
          <WorkPermitStatusBadge status={currentPermit.status} />
          <p>计划：{new Date(currentPermit.workStartTime).toLocaleString()} 至 {new Date(currentPermit.workEndTime).toLocaleString()}</p>
          <p>证书类型匹配“{currentPermit.workTypeName}”，日期覆盖整个计划区间。请在作业人员页验证资质。</p>
        </div>
        {/* 历史报告标签 */}
        {aiReport && (
          <div className="flex flex-wrap gap-1">
            {[
              { key: 'overview', label: '总览' },
              { key: 'weather', label: '天气' },
              { key: 'crosswork', label: '交叉作业' },
              { key: 'personnel', label: '人员' },
              { key: 'equipment', label: '设备' },
              { key: 'report', label: '报告' },
            ].map(tab => (
              <button
                key={tab.key}
                aria-pressed={activeTab === tab.key}
                onClick={() => setActiveTab(tab.key as any)}
                className={`px-2 py-1 rounded text-xs motion-control ${
                  activeTab === tab.key
                    ? 'bg-accent-primary text-white'
                    : 'text-text-muted hover:text-text-secondary hover:bg-bg-hover'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 内容区 */}
      <div className="flex-1 overflow-y-auto px-4 py-3">
        {!aiReport && (
          <p key={aiReportError || currentPermit.id} role={aiReportError ? 'alert' : 'status'} className="motion-feedback text-sm text-text-muted">
            {aiReportError || (currentPermit.aiReportId ? '正在读取历史分析报告…' : '暂无历史分析报告')}
          </p>
        )}

        {aiReport && (
          <div key={activeTab} className="motion-content">
            {activeTab === 'overview' && (
              <div className="space-y-4">
                {/* 风险评分 */}
                <div className={`p-4 rounded-xl ${getRiskLevelBg(aiReport.riskLevel)}`}>
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-sm font-medium text-text-heading">综合风险评分</span>
                    <span className={`text-2xl font-bold ${getRiskLevelColor(aiReport.riskLevel)}`}>
                      {aiReport.overallRiskScore}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`text-sm font-medium ${getRiskLevelColor(aiReport.riskLevel)}`}>
                      {getRiskLevelLabel(aiReport.riskLevel)}
                    </span>
                    <div className="flex-1 h-2 bg-bg-darkest rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          aiReport.riskLevel === 'low' ? 'bg-green-500' :
                          aiReport.riskLevel === 'medium' ? 'bg-yellow-500' :
                          aiReport.riskLevel === 'high' ? 'bg-orange-500' : 'bg-red-500'
                        }`}
                        style={{ width: `${aiReport.overallRiskScore}%` }}
                      />
                    </div>
                  </div>
                </div>

                {/* 建议措施 */}
                {aiReport.recommendations && aiReport.recommendations.length > 0 && (
                  <div className="p-4 bg-bg-card rounded-xl">
                    <h4 className="text-sm font-medium text-text-heading mb-2">建议措施</h4>
                    <ul className="space-y-2">
                      {aiReport.recommendations.map((rec, i) => (
                        <li key={i} className="flex items-start gap-2 text-xs text-text-secondary">
                          <span className="text-accent-primary mt-0.5">•</span>
                          <span>{rec}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* 分析概览 */}
                <div className="grid grid-cols-2 gap-3">
                  {aiReport.weatherAnalysis && (
                    <div className="p-3 bg-bg-card rounded-xl">
                      <div className="flex items-center gap-2 mb-1">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-blue-400">
                          <path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32l1.41-1.41"/>
                        </svg>
                        <span className="text-xs font-medium text-text-heading">天气</span>
                      </div>
                      <p className="text-xs text-text-muted">{aiReport.weatherAnalysis.weatherCondition}</p>
                    </div>
                  )}

                  {aiReport.crossWorkAnalysis && (
                    <div className="p-3 bg-bg-card rounded-xl">
                      <div className="flex items-center gap-2 mb-1">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-yellow-400">
                          <path d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z"/>
                        </svg>
                        <span className="text-xs font-medium text-text-heading">交叉作业</span>
                      </div>
                      <p className="text-xs text-text-muted">
                        {aiReport.crossWorkAnalysis.hasConflicts ? '存在冲突' : '无冲突'}
                      </p>
                    </div>
                  )}

                  {aiReport.personnelAnalysis && (
                    <div className="p-3 bg-bg-card rounded-xl">
                      <div className="flex items-center gap-2 mb-1">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-green-400">
                          <path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/>
                          <circle cx="9" cy="7" r="4"/>
                          <path d="M23 21v-2a4 4 0 00-3-3.87m-4-12a4 4 0 010 7.75"/>
                        </svg>
                        <span className="text-xs font-medium text-text-heading">人员</span>
                      </div>
                      <p className="text-xs text-text-muted">
                        {aiReport.personnelAnalysis.totalPersonnel}人 · {aiReport.personnelAnalysis.validCertificates}个有效证书
                      </p>
                    </div>
                  )}

                  {aiReport.equipmentAnalysis && (
                    <div className="p-3 bg-bg-card rounded-xl">
                      <div className="flex items-center gap-2 mb-1">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-purple-400">
                          <rect x="2" y="7" width="20" height="14" rx="2" ry="2"/>
                          <path d="M16 21V5a2 2 0 00-2-2h-4a2 2 0 00-2 2v16"/>
                        </svg>
                        <span className="text-xs font-medium text-text-heading">设备</span>
                      </div>
                      <p className="text-xs text-text-muted">
                        {aiReport.equipmentAnalysis.requiredEquipment.length}个设备
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'weather' && aiReport.weatherAnalysis && (
              <div className="space-y-4">
                <div className="p-4 bg-bg-card rounded-xl">
                  <h4 className="text-sm font-medium text-text-heading mb-3">天气状况</h4>
                  <div className="grid grid-cols-3 gap-4">
                    <div>
                      <span className="text-xs text-text-muted">温度</span>
                      <p className="text-lg font-semibold text-text-heading">{aiReport.weatherAnalysis.temperature}°C</p>
                    </div>
                    <div>
                      <span className="text-xs text-text-muted">湿度</span>
                      <p className="text-lg font-semibold text-text-heading">{aiReport.weatherAnalysis.humidity}%</p>
                    </div>
                    <div>
                      <span className="text-xs text-text-muted">风速</span>
                      <p className="text-lg font-semibold text-text-heading">{aiReport.weatherAnalysis.windSpeed}m/s</p>
                    </div>
                  </div>
                  <div className="mt-3 pt-3 border-t border-border">
                    <span className="text-xs text-text-muted">天气状况</span>
                    <p className="text-sm text-text-primary">{aiReport.weatherAnalysis.weatherCondition}</p>
                  </div>
                </div>

                {aiReport.weatherAnalysis.alerts.length > 0 && (
                  <div className="p-4 bg-yellow-500/10 rounded-xl">
                    <h4 className="text-sm font-medium text-yellow-400 mb-2">天气预警</h4>
                    <ul className="space-y-1">
                      {aiReport.weatherAnalysis.alerts.map((alert, i) => (
                        <li key={i} className="text-xs text-yellow-300">⚠️ {alert}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {aiReport.weatherAnalysis.impactAssessment && (
                  <div className="p-4 bg-bg-card rounded-xl">
                    <h4 className="text-sm font-medium text-text-heading mb-2">影响评估</h4>
                    <p className="text-xs text-text-secondary">{aiReport.weatherAnalysis.impactAssessment}</p>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'crosswork' && aiReport.crossWorkAnalysis && (
              <div className="space-y-4">
                {aiReport.crossWorkAnalysis.hasConflicts ? (
                  <>
                    <div className="p-4 bg-red-500/10 rounded-xl">
                      <h4 className="text-sm font-medium text-red-400 mb-2">存在交叉作业冲突</h4>
                      <p className="text-xs text-red-300">
                        检测到 {aiReport.crossWorkAnalysis.conflictingPermits.length} 个潜在冲突
                      </p>
                    </div>

                    <div className="space-y-3">
                      {aiReport.crossWorkAnalysis.conflictingPermits.map((conflict, i) => (
                        <div key={i} className="p-3 bg-bg-card rounded-xl">
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-sm font-medium text-text-heading">
                              {conflict.permitNumber}
                            </span>
                            <span className={`text-xs px-2 py-0.5 rounded-full ${
                              conflict.conflictType === 'time' ? 'bg-blue-500/10 text-blue-400' :
                              conflict.conflictType === 'space' ? 'bg-purple-500/10 text-purple-400' :
                              'bg-red-500/10 text-red-400'
                            }`}>
                              {conflict.conflictType === 'time' ? '时间冲突' :
                               conflict.conflictType === 'space' ? '空间冲突' : '时间+空间冲突'}
                            </span>
                          </div>
                          <p className="text-xs text-text-muted">{conflict.workType}</p>
                          <p className="text-xs text-text-secondary mt-1">{conflict.riskDescription}</p>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="p-4 bg-green-500/10 rounded-xl">
                    <h4 className="text-sm font-medium text-green-400 mb-1">无交叉作业冲突</h4>
                    <p className="text-xs text-green-300">未检测到时间或空间上的作业冲突</p>
                  </div>
                )}

                {aiReport.crossWorkAnalysis.coordinationMeasures.length > 0 && (
                  <div className="p-4 bg-bg-card rounded-xl">
                    <h4 className="text-sm font-medium text-text-heading mb-2">协调措施建议</h4>
                    <ul className="space-y-2">
                      {aiReport.crossWorkAnalysis.coordinationMeasures.map((measure, i) => (
                        <li key={i} className="flex items-start gap-2 text-xs text-text-secondary">
                          <span className="text-accent-primary">•</span>
                          <span>{measure}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'personnel' && aiReport.personnelAnalysis && (
              <div className="space-y-4">
                <div className="grid grid-cols-3 gap-3">
                  <div className="p-3 bg-bg-card rounded-xl text-center">
                    <p className="text-2xl font-bold text-text-heading">{aiReport.personnelAnalysis.totalPersonnel}</p>
                    <p className="text-xs text-text-muted">总人数</p>
                  </div>
                  <div className="p-3 bg-green-500/10 rounded-xl text-center">
                    <p className="text-2xl font-bold text-green-400">{aiReport.personnelAnalysis.validCertificates}</p>
                    <p className="text-xs text-text-muted">有效证书</p>
                  </div>
                  <div className="p-3 bg-red-500/10 rounded-xl text-center">
                    <p className="text-2xl font-bold text-red-400">{aiReport.personnelAnalysis.expiredCertificates}</p>
                    <p className="text-xs text-text-muted">过期证书</p>
                  </div>
                </div>

                {aiReport.personnelAnalysis.missingCertificates.length > 0 && (
                  <div className="p-4 bg-yellow-500/10 rounded-xl">
                    <h4 className="text-sm font-medium text-yellow-400 mb-2">缺失证书</h4>
                    <ul className="space-y-1">
                      {aiReport.personnelAnalysis.missingCertificates.map((cert, i) => (
                        <li key={i} className="text-xs text-yellow-300">⚠️ {cert}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="p-4 bg-bg-card rounded-xl">
                  <h4 className="text-sm font-medium text-text-heading mb-3">证书详情</h4>
                  <div className="space-y-2">
                    {aiReport.personnelAnalysis.details.map((detail, i) => (
                      <div key={i} className="flex items-center justify-between p-2 bg-bg-darkest rounded-lg">
                        <div>
                          <span className="text-xs font-medium text-text-primary">{detail.name}</span>
                          <span className="text-xs text-text-muted ml-2">{detail.certificateType}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className={`w-2 h-2 rounded-full ${detail.isValid ? 'bg-green-500' : 'bg-red-500'}`} />
                          <span className="text-xs text-text-muted">
                            {detail.expiryDate ? new Date(detail.expiryDate).toLocaleDateString() : '-'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'equipment' && aiReport.equipmentAnalysis && (
              <div className="space-y-4">
                <div className="p-4 bg-bg-card rounded-xl">
                  <h4 className="text-sm font-medium text-text-heading mb-3">所需设备</h4>
                  <div className="space-y-2">
                    {aiReport.equipmentAnalysis.requiredEquipment.map((equip, i) => (
                      <div key={i} className="flex items-center justify-between p-2 bg-bg-darkest rounded-lg">
                        <span className="text-xs text-text-primary">{equip.equipmentName}</span>
                        <span className={`text-xs px-2 py-0.5 rounded-full ${
                          equip.status === 'normal' ? 'bg-green-500/10 text-green-400' :
                          equip.status === 'maintenance' ? 'bg-yellow-500/10 text-yellow-400' :
                          'bg-red-500/10 text-red-400'
                        }`}>
                          {equip.status === 'normal' ? '正常' :
                           equip.status === 'maintenance' ? '维护中' : '停用'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {aiReport.equipmentAnalysis.issues.length > 0 && (
                  <div className="p-4 bg-yellow-500/10 rounded-xl">
                    <h4 className="text-sm font-medium text-yellow-400 mb-2">设备问题</h4>
                    <ul className="space-y-1">
                      {aiReport.equipmentAnalysis.issues.map((issue, i) => (
                        <li key={i} className="text-xs text-yellow-300">⚠️ {issue}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'report' && (
              <div className="space-y-4">
                <div className="p-4 bg-bg-card rounded-xl">
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="text-sm font-medium text-text-heading">AI 分析报告</h4>
                    <div className="flex items-center gap-2 text-xs text-text-muted">
                      <span>模型: {aiReport.aiModelUsed || '未知'}</span>
                      {aiReport.analysisDuration && (
                        <span>耗时: {Math.round(aiReport.analysisDuration / 1000)}s</span>
                      )}
                    </div>
                  </div>
                  <div className="prose prose-sm max-w-none text-text-secondary">
                    {aiReport.reportContent.split('\n').map((line, i) => (
                      <p key={i} className="text-xs">{line}</p>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default WorkPermitRightPanel;
