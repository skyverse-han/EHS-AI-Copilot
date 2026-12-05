import { englishMessages } from '../src/i18n/translate.ts';

const keys = [
  '本地模型:',
  '安全类',
  '环保类',
  '职业健康类',
  '添加',
  '下一步：作业活动梳理',
  '作业人员',
  '有效期至:',
  '风险等级',
  '动火作业',
  '临时用电作业',
  '在正式运行的电源上接拆临时电源的作业',
  '负责人',
  '监护人',
  '此路径在创建公司时设定，可通过"浏览"按钮修改',
  '本地向量推理不可用：当前项目没有经过验证的配套 tokenizer、模型输入映射和 pooling 实现；已改用离线关键词检索。',
];
for (const key of keys) console.log(englishMessages[key] ? 'OK' : 'MISSING', key.slice(0, 30));
