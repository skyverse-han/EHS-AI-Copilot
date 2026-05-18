import React, { useState } from 'react';
import { generateSingleRegulationReport, generateEnterpriseReport } from '../templates/reportGenerator';
import { RegulationFile, RegulationArticle, EnterpriseInfo } from '../types';

const ReportGeneratorTest: React.FC = () => {
  const [reportType, setReportType] = useState<'single' | 'enterprise'>('single');
  const [reportContent, setReportContent] = useState<string>('');

  // 模拟数据
  const mockRegulation: RegulationFile = {
    id: '1',
    fileName: '网络安全法.pdf',
    fileType: 'pdf',
    uploadTime: Date.now(),
    vaultFilePath: 'regulations/网络安全法.md',
    regulationName: '中华人民共和国网络安全法',
    publishOrg: '全国人民代表大会常务委员会',
    publishDate: '2016-11-07',
    effectiveDate: '2017-06-01',
    articleCount: 79,
    categoryId: null,
    categoryName: null,
    categoryConfidence: null,
    categoryManuallySet: false,
    complianceRate: 85.5,
    compliantCount: 67,
    nonCompliantCount: 8,
    unjudgedCount: 4,
    autoJudgedCount: 50,
    manualJudgedCount: 25,
    notApplicableCount: 0,
  };

  const mockArticles: RegulationArticle[] = [
    {
      id: '1',
      regulationFileId: '1',
      articleNumber: '第一条',
      title: '立法目的',
      content: '为了保障网络安全，维护网络空间主权和国家安全、社会公共利益，保护公民、法人和其他组织的合法权益，促进经济社会信息化健康发展，制定本法。',
      contentHash: 'hash1',
      isCompliant: true,
      judgmentMethod: 'auto',
      judgmentTime: Date.now(),
      judgmentConfidence: 95,
    },
    {
      id: '2',
      regulationFileId: '1',
      articleNumber: '第二条',
      title: '适用范围',
      content: '在中华人民共和国境内建设、运营、维护和使用网络，以及网络安全的监督管理，适用本法。',
      contentHash: 'hash2',
      isCompliant: true,
      judgmentMethod: 'manual',
      judgmentTime: Date.now(),
      judgmentConfidence: 100,
    },
    {
      id: '3',
      regulationFileId: '1',
      articleNumber: '第三条',
      title: '国家政策',
      content: '国家坚持网络安全与信息化发展并重，遵循积极利用、科学发展、依法管理、确保安全的方针，推进网络基础设施建设和互联互通，鼓励网络技术创新和应用，支持培养网络安全人才，建立健全网络安全保障体系，提高网络安全保护能力。',
      contentHash: 'hash3',
      isCompliant: false,
      judgmentMethod: 'manual',
      judgmentTime: Date.now(),
      judgmentConfidence: 100,
      nonComplianceDetail: {
        description: '未建立健全网络安全保障体系',
        remediationPlan: '1. 制定网络安全管理制度\n2. 建立网络安全应急响应机制\n3. 定期开展网络安全评估',
        responsiblePerson: '张三',
        deadline: '2026-06-30',
      },
    },
  ];

  const mockEnterpriseInfo: EnterpriseInfo = {
    name: '示例企业',
    industry: '互联网',
    scale: '中型',
    contactPerson: '李四',
    contactEmail: 'lisi@example.com',
  };

  const handleGenerateReport = () => {
    let content: string;
    if (reportType === 'single') {
      content = generateSingleRegulationReport(mockRegulation, mockArticles, mockEnterpriseInfo);
    } else {
      content = generateEnterpriseReport([mockRegulation], mockArticles, mockEnterpriseInfo);
    }
    setReportContent(content);
  };

  return (
    <div className="p-4">
      <h3 className="text-lg font-medium text-text-primary mb-4">报告生成测试</h3>
      
      <div className="mb-4 flex space-x-4">
        <button
          onClick={() => setReportType('single')}
          className={`px-4 py-2 rounded-md ${reportType === 'single' ? 'bg-accent-primary text-white' : 'bg-border text-text-secondary hover:bg-bg-hover'}`}
        >
          单法规报告
        </button>
        <button
          onClick={() => setReportType('enterprise')}
          className={`px-4 py-2 rounded-md ${reportType === 'enterprise' ? 'bg-accent-primary text-white' : 'bg-border text-text-secondary hover:bg-bg-hover'}`}
        >
          企业整体报告
        </button>
        <button
          onClick={handleGenerateReport}
          className="px-4 py-2 bg-accent-primary text-white rounded-md hover:bg-accent-primary/80"
        >
          生成报告
        </button>
      </div>

      {reportContent && (
        <div className="mt-4 bg-bg-card p-4 rounded-md">
          <h4 className="font-medium text-text-primary mb-2">报告内容</h4>
          <pre className="text-sm text-text-secondary whitespace-pre-wrap max-h-96 overflow-y-auto">
            {reportContent}
          </pre>
        </div>
      )}
    </div>
  );
};

export default ReportGeneratorTest;
