import { translate, translateValue } from '@/i18n/translate';
import type { RiskCompanyProfile } from '../../contracts/remediation';
import { getSessionEpoch, subscribeCompanySession } from '../../renderer/api/companySession';
import React, { useState, useEffect, useSyncExternalStore } from 'react';
import { useDualPreventionStore } from '../../store/dualPreventionStore';
import { toast } from '../ui/Toast';
import { useBusinessOperation } from '../ui/useBusinessOperation';

// 行业分类选项（参照GB/T 4754）
const INDUSTRY_OPTIONS = [
  { value: 'manufacturing', label: '制造业' },
  { value: 'chemical', label: '化工' },
  { value: 'construction', label: '建筑业' },
  { value: 'power', label: '电力' },
  { value: 'mining', label: '矿山' },
  { value: 'semiconductor', label: '半导体' },
  { value: 'food', label: '食品' },
  { value: 'pharmaceutical', label: '医药' },
  { value: 'textile', label: '纺织' },
  { value: 'other', label: '其他' },
];

// 企业规模选项
const SCALE_OPTIONS = [
  { value: 'small', label: '<50人' },
  { value: 'medium', label: '50-200人' },
  { value: 'large', label: '200-500人' },
  { value: 'xlarge', label: '>500人' },
];

// 特种设备选项
const EQUIPMENT_OPTIONS = [
  { value: 'pressure_vessel', label: '压力容器' },
  { value: 'crane', label: '起重机械' },
  { value: 'forklift', label: '叉车' },
  { value: 'elevator', label: '电梯' },
  { value: 'boiler', label: '锅炉' },
  { value: 'pressure_pipe', label: '压力管道' },
  { value: 'passenger_ropeway', label: '客运索道' },
  { value: 'amusement_ride', label: '大型游乐设施' },
];

// 常见危险化学品选项
const CHEMICAL_OPTIONS = [
  { value: 'flammable_liquid', label: '易燃液体' },
  { value: 'flammable_gas', label: '易燃气体' },
  { value: 'toxic_substance', label: '有毒物质' },
  { value: 'corrosive', label: '腐蚀性物质' },
  { value: 'oxidizer', label: '氧化性物质' },
  { value: 'explosive', label: '爆炸品' },
  { value: 'radioactive', label: '放射性物质' },
];

type CompanyProfileFormData = Omit<RiskCompanyProfile, 'id'>;

interface CompanyInfoFormProps {
  onNext: () => void;
}

const CompanyInfoForm: React.FC<CompanyInfoFormProps> = props => {
  const epoch = useSyncExternalStore(subscribeCompanySession, getSessionEpoch);
  return <CompanyProfileEditor key={epoch} {...props} />;
};

function CompanyProfileEditor({ onNext }: CompanyInfoFormProps) {
  const companyProfile = useDualPreventionStore(state => state.companyProfile);
  const saveCompanyProfile = useDualPreventionStore(state => state.saveCompanyProfile);
  const isGenerating = useDualPreventionStore(state => state.isGenerating);
  const error = useDualPreventionStore(state => state.error);
  const generateActivities = useDualPreventionStore(state => state.generateActivities);

  const [formData, setFormData] = useState<CompanyProfileFormData>({
    name: '',
    industry: '',
    scale: '',
    processDesc: '',
    specialEquipment: [],
    chemicals: [],
    riskTags: [],
  });

  const [customChemical, setCustomChemical] = useState('');
  const [showValidation, setShowValidation] = useState(false);
  const operation = useBusinessOperation();
  const missingFields = !formData.name.trim() || !formData.industry || !formData.scale;
  const feedback = showValidation && missingFields ? '请填写企业名称、行业分类和企业规模' : operation.error || error;

  // 加载已有数据
  useEffect(() => {
    if (companyProfile) {
      setFormData(companyProfile);
    }
  }, [companyProfile]);

  // 处理表单变化
  const handleChange = (field: keyof CompanyProfileFormData, value: any) => {
    setFormData(prev => ({ ...prev, [field]: value }));
  };

  // 处理多选变化
  const handleMultiSelect = (field: 'specialEquipment' | 'chemicals', value: string) => {
    setFormData(prev => {
      const current = prev[field] || [];
      const newValue = current.includes(value)
        ? current.filter(v => v !== value)
        : [...current, value];
      return { ...prev, [field]: newValue };
    });
  };

  // 添加自定义化学品
  const handleAddCustomChemical = () => {
    if (customChemical.trim()) {
      setFormData(prev => ({
        ...prev,
        chemicals: [...(prev.chemicals || []), customChemical.trim()],
      }));
      setCustomChemical('');
    }
  };

  // 移除自定义化学品
  const handleRemoveChemical = (chemical: string) => {
    setFormData(prev => ({
      ...prev,
      chemicals: (prev.chemicals || []).filter(c => c !== chemical),
    }));
  };

  // 提交表单
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    // 验证必填字段
    if (missingFields) {
      setShowValidation(true);
      return;
    }

    setShowValidation(false);
    void operation.run(async isCurrent => {
      if (!await saveCompanyProfile({ ...formData, name: formData.name.trim() }) || !isCurrent()) return;
      toast(translate('企业风险资料已保存'), 'success');
      await generateActivities();
      if (isCurrent() && !useDualPreventionStore.getState().error) onNext();
    }, translate('保存失败'));
  };

  return (
    <div className="max-w-4xl mx-auto p-6">
      {feedback && <p role="alert" className="motion-feedback text-danger">{feedback}</p>}
      <div className="mb-8">
        <h2 className="text-2xl font-bold text-text-heading mb-2">{translate("企业信息录入")}</h2>
        <p className="break-words text-text-muted">
          {translate('请填写企业基本信息，AI将根据这些信息生成针对性的风险评估建议。')}
        </p>
      </div>

      <form noValidate onSubmit={handleSubmit} aria-busy={operation.busy || isGenerating} className="space-y-6">
        <fieldset disabled={operation.busy || isGenerating} className="min-w-0 space-y-6 border-0 p-0">
        {/* 企业名称 */}
        <div>
          <label className="block text-sm font-medium text-text-heading mb-2">
            {translate('企业名称')} <span className="text-red-500">*</span>
          </label>
          <input
            type="text"
            value={translateValue(formData.name)}
            onChange={(e) => handleChange('name', e.target.value)}
            className="w-full px-4 py-2 bg-bg-dark border border-border rounded-lg text-text-primary focus:outline-none focus:border-accent-primary"
            placeholder={translate("请输入企业名称")}
            aria-invalid={showValidation && !formData.name.trim()}
            required
          />
        </div>

        {/* 行业分类 */}
        <div>
          <label className="block text-sm font-medium text-text-heading mb-2">
            {translate('行业分类')} <span className="text-red-500">*</span>
          </label>
          <select
            value={formData.industry}
            onChange={(e) => handleChange('industry', e.target.value)}
            className="w-full px-4 py-2 bg-bg-dark border border-border rounded-lg text-text-primary focus:outline-none focus:border-accent-primary"
            required
          >
            <option value="">{translate("请选择行业分类")}</option>
            {INDUSTRY_OPTIONS.map(option => (
              <option key={option.value} value={option.value}>
                {translate(option.label)}
              </option>
            ))}
          </select>
        </div>

        {/* 企业规模 */}
        <div>
          <label className="block text-sm font-medium text-text-heading mb-2">
            {translate('企业规模')} <span className="text-red-500">*</span>
          </label>
          <select
            value={formData.scale}
            onChange={(e) => handleChange('scale', e.target.value)}
            className="w-full px-4 py-2 bg-bg-dark border border-border rounded-lg text-text-primary focus:outline-none focus:border-accent-primary"
            required
          >
            <option value="">{translate("请选择企业规模")}</option>
            {SCALE_OPTIONS.map(option => (
              <option key={option.value} value={option.value}>
                {translate(option.label)}
              </option>
            ))}
          </select>
        </div>

        {/* 主要工艺描述 */}
        <div>
          <label className="block text-sm font-medium text-text-heading mb-2">
            {translate('主要工艺描述')}
          </label>
          <textarea
            value={translateValue(formData.processDesc)}
            onChange={(e) => handleChange('processDesc', e.target.value)}
            className="w-full px-4 py-2 bg-bg-dark border border-border rounded-lg text-text-primary focus:outline-none focus:border-accent-primary"
            rows={4}
            placeholder={translate("请简要描述企业主要生产工艺（100字以内）")}
            maxLength={100}
          />
          <p className="text-xs text-text-muted mt-1">
            {(formData.processDesc || '').length}/100
          </p>
        </div>

        {/* 特种设备类型 */}
        <div>
          <label className="block text-sm font-medium text-text-heading mb-2">
            {translate('特种设备类型')}
          </label>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {EQUIPMENT_OPTIONS.map(option => (
              <label
                key={option.value}
                className={`flex items-center gap-2 p-3 rounded-lg border cursor-pointer transition-colors ${
                  (formData.specialEquipment || []).includes(option.value)
                    ? 'bg-accent-primary/10 border-accent-primary text-accent-primary'
                    : 'bg-bg-dark border-border text-text-secondary hover:border-accent-primary/50'
                }`}
              >
                <input
                  type="checkbox"
                  checked={(formData.specialEquipment || []).includes(option.value)}
                  onChange={() => handleMultiSelect('specialEquipment', option.value)}
                  className="sr-only"
                />
                <div className={`w-4 h-4 rounded border flex items-center justify-center ${
                  (formData.specialEquipment || []).includes(option.value)
                    ? 'bg-accent-primary border-accent-primary'
                    : 'border-border'
                }`}>
                  {(formData.specialEquipment || []).includes(option.value) && (
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3">
                      <polyline points="20 6 9 17 4 12"/>
                    </svg>
                  )}
                </div>
                <span className="min-w-0 break-words text-sm leading-snug">{translate(option.label)}</span>
              </label>
            ))}
          </div>
        </div>

        {/* 危险化学品 */}
        <div>
          <label className="block text-sm font-medium text-text-heading mb-2">
            {translate('涉及危险化学品')}
          </label>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3">
            {CHEMICAL_OPTIONS.map(option => (
              <label
                key={option.value}
                className={`flex items-center gap-2 p-3 rounded-lg border cursor-pointer transition-colors ${
                  (formData.chemicals || []).includes(option.value)
                    ? 'bg-accent-primary/10 border-accent-primary text-accent-primary'
                    : 'bg-bg-dark border-border text-text-secondary hover:border-accent-primary/50'
                }`}
              >
                <input
                  type="checkbox"
                  checked={(formData.chemicals || []).includes(option.value)}
                  onChange={() => handleMultiSelect('chemicals', option.value)}
                  className="sr-only"
                />
                <div className={`w-4 h-4 rounded border flex items-center justify-center ${
                  (formData.chemicals || []).includes(option.value)
                    ? 'bg-accent-primary border-accent-primary'
                    : 'border-border'
                }`}>
                  {(formData.chemicals || []).includes(option.value) && (
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3">
                      <polyline points="20 6 9 17 4 12"/>
                    </svg>
                  )}
                </div>
                <span className="min-w-0 break-words text-sm leading-snug">{translate(option.label)}</span>
              </label>
            ))}
          </div>

          {/* 自定义化学品输入 */}
          <div className="flex gap-2">
            <input
              type="text"
              value={customChemical}
              onChange={(e) => setCustomChemical(e.target.value)}
              className="flex-1 px-4 py-2 bg-bg-dark border border-border rounded-lg text-text-primary focus:outline-none focus:border-accent-primary"
              placeholder={translate("输入自定义化学品名称")}
              onKeyPress={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddCustomChemical();
                }
              }}
            />
            <button
              type="button"
              onClick={handleAddCustomChemical}
              className="px-4 py-2 bg-accent-primary text-white rounded-lg hover:bg-accent-primary/80 motion-control"
            >
              {translate('添加')}
            </button>
          </div>

          {/* 已选化学品标签 */}
          {(formData.chemicals || []).length > 0 && (
            <div className="flex flex-wrap gap-2 mt-3">
              {(formData.chemicals || []).map(chemical => {
                const option = CHEMICAL_OPTIONS.find(o => o.value === chemical);
                return (
                  <span
                    key={chemical}
                    className="inline-flex items-center gap-1 px-3 py-1 bg-accent-primary/10 text-accent-primary rounded-full text-sm"
                  >
                    {option ? option.label : chemical}
                    <button
                      type="button"
                      onClick={() => handleRemoveChemical(chemical)}
                      className="ml-1 hover:text-accent-primary/80"
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                      </svg>
                    </button>
                  </span>
                );
              })}
            </div>
          )}
        </div>

        {/* AI风险标签预览 */}
        {companyProfile?.riskTags && companyProfile.riskTags.length > 0 && (
          <div>
            <label className="block text-sm font-medium text-text-heading mb-2">
              {translate("AI识别的风险标签")}
            </label>
            <div className="flex flex-wrap gap-2">
              {companyProfile.riskTags.map((tag, index) => (
                <span
                  key={index}
                  className="px-3 py-1 bg-yellow-500/10 text-yellow-500 rounded-full text-sm"
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* 提交按钮 */}
        <div className="flex justify-end pt-6">
          <button
            type="submit"
            disabled={operation.busy || isGenerating}
            className="px-8 py-3 bg-accent-primary text-white rounded-lg font-medium hover:bg-accent-primary/80 motion-control disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isGenerating ? (
              <span className="flex items-center gap-2">
                <svg aria-hidden="true" className="motion-safe:animate-spin h-4 w-4" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"/>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
                </svg>
                {translate('AI分析中...')}
              </span>
            ) : (
              translate('下一步：作业活动梳理')
            )}
          </button>
        </div>
        </fieldset>
      </form>
    </div>
  );
};

export default CompanyInfoForm;
