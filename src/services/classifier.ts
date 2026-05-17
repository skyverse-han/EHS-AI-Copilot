import { Category } from '../types';

export interface ClassificationResult {
  categoryId: string | null;
  categoryName: string | null;
  parentCategoryId: string | null;
  parentCategoryName: string | null;
  confidence: number;
  matchedKeywords: string[];
}

interface CategoryScore {
  categoryId: string;
  categoryName: string;
  parentId: string | null;
  parentName: string | null;
  score: number;
  matchedKeywords: string[];
}

/**
 * 基于关键字频率的法规文件分类器
 * 权重规则：
 * - 标题/文件名中出现：3x
 * - 前1000字符中出现：2x
 * - 正文中出现：1x
 */
export function classifyRegulation(
  text: string,
  fileName: string,
  regulationName: string,
  categories: Category[]
): ClassificationResult {
  // 构建文本语料库
  const titleText = `${fileName} ${regulationName}`.toLowerCase();
  const first1000 = text.substring(0, 1000).toLowerCase();
  const bodyText = text.toLowerCase();

  // 获取所有叶子分类（level 2）和一级分类
  const leafCategories = categories.filter(c => c.level === 2);
  const parentCategories = categories.filter(c => c.level === 1);

  // 计算每个分类的得分
  const scores: CategoryScore[] = [];

  // 先计算二级分类的得分
  for (const cat of leafCategories) {
    const keywords: string[] = typeof cat.keywords === 'string' ? JSON.parse(cat.keywords) : cat.keywords;
    let score = 0;
    const matched: string[] = [];

    for (const keyword of keywords) {
      const kw = keyword.toLowerCase();

      // 标题中匹配（权重 3x）
      const titleCount = (titleText.match(new RegExp(kw, 'g')) || []).length;
      if (titleCount > 0) {
        score += titleCount * 3;
        if (!matched.includes(keyword)) matched.push(keyword);
      }

      // 前1000字符中匹配（权重 2x）
      const first1000Count = (first1000.match(new RegExp(kw, 'g')) || []).length;
      if (first1000Count > 0) {
        score += first1000Count * 2;
        if (!matched.includes(keyword)) matched.push(keyword);
      }

      // 正文中匹配（权重 1x）
      const bodyCount = (bodyText.match(new RegExp(kw, 'g')) || []).length;
      if (bodyCount > 0) {
        score += bodyCount;
        if (!matched.includes(keyword)) matched.push(keyword);
      }
    }

    // 查找父分类名称
    const parent = parentCategories.find(p => p.id === cat.parentId);

    scores.push({
      categoryId: cat.id,
      categoryName: cat.name,
      parentId: cat.parentId,
      parentName: parent?.name || null,
      score,
      matchedKeywords: matched,
    });
  }

  // 计算一级分类的得分（用于没有二级分类匹配的情况）
  for (const cat of parentCategories) {
    const keywords: string[] = typeof cat.keywords === 'string' ? JSON.parse(cat.keywords) : cat.keywords;
    let score = 0;
    const matched: string[] = [];

    for (const keyword of keywords) {
      const kw = keyword.toLowerCase();

      // 标题中匹配（权重 3x）
      const titleCount = (titleText.match(new RegExp(kw, 'g')) || []).length;
      if (titleCount > 0) {
        score += titleCount * 3;
        if (!matched.includes(keyword)) matched.push(keyword);
      }

      // 前1000字符中匹配（权重 2x）
      const first1000Count = (first1000.match(new RegExp(kw, 'g')) || []).length;
      if (first1000Count > 0) {
        score += first1000Count * 2;
        if (!matched.includes(keyword)) matched.push(keyword);
      }

      // 正文中匹配（权重 1x）
      const bodyCount = (bodyText.match(new RegExp(kw, 'g')) || []).length;
      if (bodyCount > 0) {
        score += bodyCount;
        if (!matched.includes(keyword)) matched.push(keyword);
      }
    }

    scores.push({
      categoryId: cat.id,
      categoryName: cat.name,
      parentId: null,
      parentName: null,
      score,
      matchedKeywords: matched,
    });
  }

  // 按得分排序
  scores.sort((a, b) => b.score - a.score);

  // 如果没有匹配任何关键字，返回未分类
  if (scores.length === 0 || scores[0].score === 0) {
    return {
      categoryId: null,
      categoryName: null,
      parentCategoryId: null,
      parentCategoryName: null,
      confidence: 0,
      matchedKeywords: [],
    };
  }

  // 计算总分
  const totalScore = scores.reduce((sum, s) => sum + s.score, 0);

  // 找到得分最高的分类
  const best = scores[0];

  // 计算置信度
  const confidence = Math.min(100, Math.round((best.score / totalScore) * 100));

  // 如果是二级分类，返回二级分类信息
  if (best.parentId) {
    return {
      categoryId: best.categoryId,
      categoryName: best.categoryName,
      parentCategoryId: best.parentId,
      parentCategoryName: best.parentName,
      confidence,
      matchedKeywords: best.matchedKeywords,
    };
  }

  // 如果是一级分类，检查是否有对应的二级分类得分较高
  const childScores = scores.filter(s => s.parentId === best.categoryId);
  if (childScores.length > 0 && childScores[0].score > 0) {
    const bestChild = childScores[0];
    const childConfidence = Math.min(100, Math.round((bestChild.score / totalScore) * 100));
    return {
      categoryId: bestChild.categoryId,
      categoryName: bestChild.categoryName,
      parentCategoryId: best.categoryId,
      parentCategoryName: best.categoryName,
      confidence: childConfidence,
      matchedKeywords: bestChild.matchedKeywords,
    };
  }

  // 只匹配到一级分类
  return {
    categoryId: best.categoryId,
    categoryName: best.categoryName,
    parentCategoryId: null,
    parentCategoryName: null,
    confidence,
    matchedKeywords: best.matchedKeywords,
  };
}
