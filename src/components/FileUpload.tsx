import React, { useState } from 'react';
import { parsePDF, parseWord, identifyArticles } from '../renderer/utils/fileParser';
import { toast } from './ui';

const FileUpload: React.FC = () => {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{ text: string; metadata: any; articles: any[] } | null>(null);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setLoading(true);
    try {
      let parsedResult;
      if (file.name.endsWith('.pdf')) {
        parsedResult = await parsePDF(file);
      } else if (file.name.endsWith('.docx')) {
        parsedResult = await parseWord(file);
      } else {
        toast('仅支持PDF和Word文件', 'error');
        setLoading(false);
        return;
      }

      const articles = identifyArticles(parsedResult.text);
      setResult({
        text: parsedResult.text,
        metadata: parsedResult.metadata,
        articles
      });
    } catch (error) {
      console.error('文件解析失败:', error);
      toast('文件解析失败，请重试', 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="p-4">
      <h3 className="text-lg font-medium text-text-primary mb-4">文件上传与解析</h3>
      <input
        type="file"
        accept=".pdf,.docx"
        onChange={handleFileUpload}
        className="mb-4"
      />
      {loading && <p className="text-text-secondary">解析中...</p>}
      {result && (
        <div className="mt-4 space-y-4">
          <div className="bg-bg-card p-4 rounded-md">
            <h4 className="font-medium text-text-primary mb-2">提取的元数据</h4>
            <pre className="text-sm text-text-secondary whitespace-pre-wrap">
              {JSON.stringify(result.metadata, null, 2)}
            </pre>
          </div>
          <div className="bg-bg-card p-4 rounded-md">
            <h4 className="font-medium text-text-primary mb-2">识别的条款</h4>
            <ul className="space-y-2">
              {result.articles.map((article, index) => (
                <li key={index} className="border-b border-border pb-2">
                  <div className="font-medium text-text-primary">{article.articleNumber}</div>
                  <div className="text-sm text-text-secondary mt-1">{article.content.substring(0, 100)}...</div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
};

export default FileUpload;
