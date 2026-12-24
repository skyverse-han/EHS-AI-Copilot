use crate::jsutil::js_number;
use crate::types::{
    OutlineChapter, Stage1Output, Stage2Output, Stage3Output, Stage4Output, TrainingAudience,
    TrainingJob,
};

struct Profile {
    label: &'static str,
    style: &'static str,
    focus: &'static str,
}

fn profile(audience: TrainingAudience) -> Profile {
    match audience {
        TrainingAudience::NewEmployee => Profile {
            label: "新员工",
            style: "简明直白、图文并茂、避免术语缩写",
            focus: "基础法规义务、企业安全文化、岗前必知风险、紧急报告流程",
        },
        TrainingAudience::Operator => Profile {
            label: "操作工",
            style: "口语化、贴近实际操作、案例导向",
            focus: "具体岗位危险源、标准操作规程、个人防护用品使用、事故案例警示",
        },
        TrainingAudience::Manager => Profile {
            label: "管理层",
            style: "专业严谨、数据支撑、聚焦责任与决策",
            focus: "法律责任与刑事风险、安全生产标准化体系要求、事故成本分析、绩效指标管理",
        },
    }
}

fn source_prompt(job: &TrainingJob) -> String {
    let Some(source) = &job.source_snapshot else {
        return String::new();
    };
    format!(
        "【企业提供的{}资料，仅用作背景】{}",
        source.source.kind_label(),
        source.prompt_material()
    )
}

fn local_regulations_prompt(stage2: &Stage2Output) -> String {
    let lines: Vec<String> = stage2
        .regulations
        .iter()
        .filter(|item| item.is_verified())
        .map(|item| format!("{} {}：{}", item.name, item.article, item.summary))
        .collect();
    if lines.is_empty() {
        "未找到可引用的本地法规条款".into()
    } else {
        lines.join("；")
    }
}

fn present_line(value: Option<&str>, render: impl FnOnce(&str) -> String) -> String {
    match value {
        Some(text) if !text.is_empty() => render(text),
        _ => String::new(),
    }
}

pub fn slide_bounds(duration: f64) -> (i64, i64) {
    let low = (duration / 5.0).floor().max(3.0) as i64;
    let high = (duration / 3.0).floor().max(5.0) as i64;
    (low, high)
}

pub fn build_stage1_prompt(job: &TrainingJob) -> String {
    let profile = profile(job.input.audience);
    let industry = present_line(job.input.industry.as_deref(), |value| {
        format!("- 行业类型：{value}")
    });
    let emphasis = present_line(job.input.emphasis.as_deref(), |value| {
        format!("- 特殊强调：{value}")
    });
    let count = match job.input.audience_count {
        Some(count) if count > 0 => format!("- 参与人数：{count} 人"),
        _ => String::new(),
    };
    [
        "你是一名资深安全培训师。请根据以下培训需求，解析为结构化的需求卡片。".to_string(),
        String::new(),
        "【培训需求】".into(),
        format!("- 培训主题：{}", job.input.topic),
        format!("- 受众类型：{}", profile.label),
        format!("- 培训时长：{} 分钟", job.input.duration),
        industry,
        emphasis,
        count,
        String::new(),
        source_prompt(job),
        String::new(),
        "【受众特征】".into(),
        format!("- 内容侧重：{}", profile.focus),
        format!("- 语言风格：{}", profile.style),
        String::new(),
        "请严格按以下 JSON 格式输出，不要输出任何 JSON 以外的内容：".into(),
        "{".into(),
        "  \"objectives\": [\"学习目标1\", \"学习目标2\", \"学习目标3\"],".into(),
        "  \"knowledgePoints\": [\"知识点1\", \"知识点2\", \"知识点3\", \"知识点4\", \"知识点5\"],".into(),
        "  \"searchKeywords\": [\"关键词1\", \"关键词2\", \"关键词3\", \"关键词4\", \"关键词5\", \"关键词6\"]".into(),
        "}".into(),
        String::new(),
        "要求：".into(),
        "1. 学习目标 3~5 条，每条用\"能够...\"开头，可量化".into(),
        "2. 核心知识点 5~8 个，覆盖培训主题的关键方面".into(),
        "3. 搜索关键词 6~12 条，用于后续本地法规检索".into(),
    ]
    .join("\n")
}

pub fn build_stage3_prompt(
    job: &TrainingJob,
    stage1: &Stage1Output,
    stage2: &Stage2Output,
) -> String {
    let profile = profile(job.input.audience);
    [
        "你是一名资深培训课程设计师。请根据以下信息生成培训大纲。".to_string(),
        String::new(),
        format!("【培训主题】{}", job.input.topic),
        format!("【受众】{}（{}）", profile.label, profile.style),
        format!("【总时长】{} 分钟", job.input.duration),
        format!("【学习目标】{}", stage1.objectives.join("；")),
        format!("【核心知识点】{}", stage1.knowledge_points.join("；")),
        source_prompt(job),
        format!("【本地法规】{}", local_regulations_prompt(stage2)),
        String::new(),
        "请严格按以下 JSON 格式输出，不要输出任何 JSON 以外的内容：".into(),
        "{".into(),
        "  \"outline\": {".into(),
        "    \"chapters\": [".into(),
        "      {".into(),
        "        \"title\": \"章节标题\",".into(),
        "        \"duration\": 15,".into(),
        "        \"objectives\": [\"本章目标1\", \"本章目标2\"],".into(),
        "        \"keyPoints\": [\"要点1\", \"要点2\", \"要点3\"],".into(),
        "        \"interaction\": \"互动设计描述\"".into(),
        "      }".into(),
        "    ]".into(),
        "  }".into(),
        "}".into(),
        String::new(),
        "要求：".into(),
        "1. 章节数量根据时长自动调整：30分钟 2~3 章，1小时 3~5 章，2小时 5~7 章，半天 6~9 章"
            .into(),
        "2. 各章时长之和必须等于总时长（误差不超过 10%）".into(),
        "3. 每章必须包含至少一个互动设计".into(),
        "4. 第一章应为导入/概述，最后一章应为总结/考核".into(),
        "5. 引用法规仅使用上面的本地资料，虚构示例标为情景题".into(),
    ]
    .join("\n")
}

pub fn build_stage4_prompt(
    job: &TrainingJob,
    stage2: &Stage2Output,
    chapter: &OutlineChapter,
) -> String {
    let profile = profile(job.input.audience);
    let (low, high) = slide_bounds(chapter.duration);
    [
        "你是一名资深安全培训师。请为以下章节生成 PPT 内容。".to_string(),
        String::new(),
        format!("【培训主题】{}", job.input.topic),
        format!("【受众】{}（{}）", profile.label, profile.style),
        format!("【章节标题】{}", chapter.title),
        format!("【本章时长】{} 分钟", js_number(chapter.duration)),
        format!("【本章目标】{}", chapter.objectives.join("；")),
        format!("【本章要点】{}", chapter.key_points.join("；")),
        format!("【互动设计】{}", chapter.interaction),
        source_prompt(job),
        format!("【本地法规】{}", local_regulations_prompt(stage2)),
        String::new(),
        "请严格按以下 JSON 格式输出，不要输出任何 JSON 以外的内容：".into(),
        "{".into(),
        "  \"slides\": [".into(),
        "    {".into(),
        "      \"title\": \"页面标题\",".into(),
        "      \"bullets\": [\"要点1\", \"要点2\", \"要点3\"],".into(),
        "      \"speakerNote\": \"演讲备注（100~200字，口语化，包含讲解要点和过渡语）\",".into(),
        "      \"visualDescription\": \"视觉辅助描述（建议的图示、表格或图片说明）\"".into(),
        "    }".into(),
        "  ],".into(),
        "  \"interaction\": [\"互动问题1\"],".into(),
        "  \"keyMessage\": \"本章核心记忆点（1句话）\"".into(),
        "}".into(),
        String::new(),
        "要求：".into(),
        format!("1. 页面数量：{low}~{high} 页"),
        "2. 每页 bullets 3~5 条，简洁明了".into(),
        "3. speakerNote 要口语化，像真人在讲课".into(),
        "4. 引用法规仅使用上面的本地资料。需要情景演练时标为情景题，不编造真实事故".into(),
        format!("5. 受众为{}时，语言风格要{}", profile.label, profile.style),
    ]
    .join("\n")
}

pub fn build_stage5_quiz_prompt(
    job: &TrainingJob,
    stage3: &Stage3Output,
    stage4: &Stage4Output,
) -> String {
    let chapters = stage3
        .outline
        .chapters
        .iter()
        .enumerate()
        .map(|(index, chapter)| format!("{}. {}", index + 1, chapter.title))
        .collect::<Vec<_>>()
        .join("\n");
    let summary = stage4
        .chapters
        .iter()
        .enumerate()
        .map(|(index, chapter)| format!("第{}章: {}", index + 1, chapter.key_message))
        .collect::<Vec<_>>()
        .join("\n");
    [
        "你是一名安全培训考核专家。请根据以下培训内容生成考题库。".to_string(),
        String::new(),
        format!("【培训主题】{}", job.input.topic),
        source_prompt(job),
        format!("【章节列表】{chapters}"),
        String::new(),
        "【培训内容摘要】".into(),
        summary,
        String::new(),
        "请严格按以下 JSON 格式输出，不要输出任何 JSON 以外的内容：".into(),
        "{".into(),
        "  \"singleChoice\": [".into(),
        "    {".into(),
        "      \"question\": \"题干\",".into(),
        "      \"options\": {\"A\": \"选项A\", \"B\": \"选项B\", \"C\": \"选项C\", \"D\": \"选项D\"},".into(),
        "      \"answer\": \"A\",".into(),
        "      \"explanation\": \"解析\"".into(),
        "    }".into(),
        "  ],".into(),
        "  \"multiChoice\": [".into(),
        "    {".into(),
        "      \"question\": \"题干（以下正确的有几项）\",".into(),
        "      \"options\": {\"A\": \"选项A\", \"B\": \"选项B\", \"C\": \"选项C\", \"D\": \"选项D\", \"E\": \"选项E\"},".into(),
        "      \"answer\": [\"A\", \"B\", \"D\"],".into(),
        "      \"explanation\": \"解析\"".into(),
        "    }".into(),
        "  ],".into(),
        "  \"trueFalse\": [".into(),
        "    {".into(),
        "      \"statement\": \"判断陈述\",".into(),
        "      \"answer\": true,".into(),
        "      \"explanation\": \"解析\"".into(),
        "    }".into(),
        "  ],".into(),
        "  \"caseAnalysis\": [".into(),
        "    {".into(),
        "      \"scenario\": \"事故情境描述（100字）\",".into(),
        "      \"questions\": [\"分析问题1\", \"分析问题2\", \"分析问题3\"],".into(),
        "      \"referenceAnswer\": \"参考答案要点\"".into(),
        "    }".into(),
        "  ]".into(),
        "}".into(),
        String::new(),
        "要求：".into(),
        "1. 单选题 10 道，覆盖各章节核心知识点".into(),
        "2. 多选题 5 道，考查综合理解".into(),
        "3. 判断题 10 道，覆盖常见误区".into(),
        "4. 情景分析题 2 道，虚构示例标为情景题，不编造真实事故".into(),
        "5. 难度分布：简单 40% / 中等 40% / 较难 20%".into(),
    ]
    .join("\n")
}
