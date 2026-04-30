import React, { useEffect, useState } from 'react';
import { RegulationFile } from '../types';
import { parsePDF, parseWord, identifyArticles, extractMetadata } from '../renderer/utils/fileParser';
import { useUploadStore } from '../store/uploadStore';
import { useThemeStore } from '../store/themeStore';

const LeftPanel: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [apiConfig, setApiConfig] = useState({ key: '', provider: 'anthropic' });
  const [filePath, setFilePath] = useState('D:\ComplianceVault');
  const { addUploadedFile, setCurrentFile, setArticles, uploadedFiles, setUploadedFiles } = useUploadStore();
  const { isDarkMode, setTheme } = useThemeStore();

  useEffect(() => {
    // 从主进程获取法规文件
    const fetchRegulationFiles = async () => {
      try {
        // 模拟数据，实际应该从数据库获取
        const mockFiles: RegulationFile[] = [
          {
            id: '1',
            fileName: '网络安全法.pdf',
            fileType: 'pdf',
            uploadTime: Date.now() - 86400000,
            vaultFilePath: 'regulations/网络安全法.md',
            regulationName: '中华人民共和国网络安全法',
            publishOrg: '全国人民代表大会常务委员会',
            publishDate: '2016-11-07',
            effectiveDate: '2017-06-01',
            articleCount: 79,
            complianceRate: 85.5,
            compliantCount: 67,
            nonCompliantCount: 8,
            unjudgedCount: 4,
            autoJudgedCount: 50,
            manualJudgedCount: 25,
          },
          {
            id: '2',
            fileName: '数据安全法.docx',
            fileType: 'docx',
            uploadTime: Date.now() - 172800000,
            vaultFilePath: 'regulations/数据安全法.md',
            regulationName: '中华人民共和国数据安全法',
            publishOrg: '全国人民代表大会常务委员会',
            publishDate: '2021-06-10',
            effectiveDate: '2021-09-01',
            articleCount: 55,
            complianceRate: 92.1,
            compliantCount: 51,
            nonCompliantCount: 2,
            unjudgedCount: 2,
            autoJudgedCount: 40,
            manualJudgedCount: 15,
          },
        ];
        setUploadedFiles(mockFiles);
      } catch (error) {
        console.error('获取法规文件失败:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchRegulationFiles();
  }, [setUploadedFiles]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      setLoading(true);
      let parsedResult;
      if (file.name.endsWith('.pdf')) {
        parsedResult = await parsePDF(file);
      } else if (file.name.endsWith('.docx')) {
        parsedResult = await parseWord(file);
      } else {
        alert('仅支持PDF和Word文件');
        return;
      }

      const articles = identifyArticles(parsedResult.text);

      // 创建新的法规文件对象
      const newFile: RegulationFile = {
        id: Date.now().toString(),
        fileName: file.name,
        fileType: file.name.endsWith('.pdf') ? 'pdf' : 'docx',
        uploadTime: Date.now(),
        vaultFilePath: `regulations/${file.name.replace(/\.(pdf|docx)$/i, '.md')}`,
        regulationName: parsedResult.metadata.regulationName,
        publishOrg: parsedResult.metadata.publishOrg,
        publishDate: parsedResult.metadata.publishDate,
        effectiveDate: parsedResult.metadata.effectiveDate,
        articleCount: articles.length,
        complianceRate: 0,
        compliantCount: 0,
        nonCompliantCount: 0,
        unjudgedCount: articles.length,
        autoJudgedCount: 0,
        manualJudgedCount: 0,
      };

      // 创建法规条款对象
      const regulationArticles: RegulationArticle[] = articles.map((article, index) => ({
        id: `${Date.now()}-${index}`,
        regulationFileId: newFile.id,
        articleNumber: article.articleNumber,
        title: article.articleNumber,
        content: article.content,
        contentHash: '',
        isCompliant: null,
        judgmentMethod: 'pending_review',
        judgmentTime: null,
        judgmentConfidence: null,
      }));

      // 更新store
      addUploadedFile(newFile);
      setArticles(regulationArticles);
      alert('文件上传成功！');
    } catch (error) {
      console.error('文件上传失败:', error);
      alert('文件上传失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  const handleFileClick = (file: RegulationFile) => {
    // 切换到指定文件，不创建新的模拟数据
    // setCurrentFile会自动从fileArticlesMap中获取该文件的articles
    setCurrentFile(file);
  };

  const handleSearch = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchTerm(e.target.value);
  };

  const filteredFiles = uploadedFiles.filter(file =>
    file.regulationName.toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <div className="h-full bg-bg-darkest flex flex-col">
      {/* 顶部工具栏 */}
      <div className="p-4 border-b border-border">
        <h2 className="text-xl font-bold text-text-heading">法规文件</h2>
        <div className="mt-2 flex space-x-2">
          <label className="px-3 py-1 bg-accent-primary text-white rounded-md text-sm cursor-pointer hover:bg-accent-primary/80 transition-colors">
            + 上传
            <input 
              type="file" 
              accept=".pdf,.docx" 
              onChange={handleFileUpload} 
              className="hidden"
            />
          </label>
          <div className="relative">
            <input 
              type="text" 
              placeholder="搜索法规..." 
              value={searchTerm} 
              onChange={handleSearch}
              className="px-3 py-1 bg-border text-text-primary rounded-md text-sm w-32 focus:outline-none focus:ring-1 focus:ring-accent-primary"
            />
          </div>
          <button 
            onClick={() => setShowSettings(!showSettings)}
            className="px-3 py-1 bg-border text-text-secondary rounded-md text-sm hover:bg-bg-hover transition-colors"
          >
            设置
          </button>
        </div>
      </div>

      {/* 设置面板 */}
      {showSettings && (
        <div className="p-4 border-b border-border bg-bg-card">
          <h3 className="font-medium text-text-primary mb-3">设置</h3>
          <div className="space-y-3">
            <div>
              <label className="block text-text-secondary text-sm mb-1">深色/浅色模式</label>
              <div className="flex items-center space-x-2">
                <button 
                  onClick={() => setTheme(true)}
                  className={`px-3 py-1 rounded-md text-sm ${isDarkMode ? 'bg-accent-primary text-white' : 'bg-border text-text-secondary'}`}
                >
                  深色
                </button>
                <button 
                  onClick={() => setTheme(false)}
                  className={`px-3 py-1 rounded-md text-sm ${!isDarkMode ? 'bg-accent-primary text-white' : 'bg-border text-text-secondary'}`}
                >
                  浅色
                </button>
              </div>
            </div>
            <div>
              <label className="block text-text-secondary text-sm mb-1">API接入配置</label>
              <input 
                type="text" 
                placeholder="API Key" 
                value={apiConfig.key}
                onChange={(e) => setApiConfig({ ...apiConfig, key: e.target.value })}
                className="w-full px-3 py-1 bg-bg-darkest border border-border rounded-md text-sm text-text-primary"
              />
              <select 
                value={apiConfig.provider}
                onChange={(e) => setApiConfig({ ...apiConfig, provider: e.target.value })}
                className="w-full mt-1 px-3 py-1 bg-bg-darkest border border-border rounded-md text-sm text-text-primary"
              >
                <option value="anthropic">Anthropic</option>
                <option value="openai">OpenAI</option>
              </select>
            </div>
            <div>
              <label className="block text-text-secondary text-sm mb-1">文件保存路径</label>
              <input 
                type="text" 
                value={filePath}
                onChange={(e) => setFilePath(e.target.value)}
                className="w-full px-3 py-1 bg-bg-darkest border border-border rounded-md text-sm text-text-primary"
              />
              <button className="mt-1 px-3 py-1 bg-border text-text-secondary rounded-md text-sm">
                浏览
              </button>
            </div>
            <button className="w-full px-3 py-1 bg-accent-primary text-white rounded-md text-sm hover:bg-accent-primary/80 transition-colors">
              保存设置
            </button>
          </div>
        </div>
      )}

      {/* 文件列表 */}
      <div className="flex-1 overflow-y-auto p-2">
        {loading ? (
          <div className="text-center text-text-muted py-4">加载中...</div>
        ) : filteredFiles.length === 0 ? (
          <div className="text-center text-text-muted py-4">
            <div className="text-4xl mb-2">📄</div>
            <p>暂无法规文件</p>
            <p className="text-sm mt-1">上传法规文件开始合规体检</p>
          </div>
        ) : (
          filteredFiles.map((file) => (
            <div
              key={file.id}
              onClick={() => handleFileClick(file)}
              className="mb-2 p-3 bg-bg-card rounded-md hover:bg-bg-hover transition-colors cursor-pointer"
            >
              <div className="font-medium text-text-primary">{file.regulationName}</div>
              <div className="text-xs text-text-secondary mt-1">
                {file.articleCount} 条 | 合规率 {file.complianceRate.toFixed(1)}%
              </div>
              <div className="mt-2 h-1.5 bg-border rounded-full overflow-hidden">
                <div
                  className={`h-full ${file.complianceRate >= 80 ? 'bg-success' : file.complianceRate >= 50 ? 'bg-warning' : 'bg-danger'}`}
                  style={{ width: `${file.complianceRate}%` }}
                ></div>
              </div>
            </div>
          ))
        )}
      </div>

      {/* 底部状态栏 */}
      <div className="p-2 border-t border-border text-xs text-text-muted">
        <div>本地模型: 就绪</div>
        <div>Vault: 未设置</div>
      </div>
    </div>
  );
};

export default LeftPanel;
