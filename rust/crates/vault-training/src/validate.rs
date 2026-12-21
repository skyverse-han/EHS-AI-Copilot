use crate::error::TrainingError;
use crate::jsutil::{is_js_ws, js_trim, utf16_len};
use crate::types::{
    CaseAnalysis, ChapterContent, ChoiceOptions, MultiChoice, MultiOptions, OutlineChapter, Quiz,
    SingleChoice, SlideContent, Stage1Output, Stage3Output, Stage4Output, TrueFalse,
};
use serde_json::{Map, Value};

const QUIZ_MESSAGE: &str = "题库缺少有效题目、选项或答案，请重新生成";
const OUTLINE_MESSAGE: &str = "培训大纲需包含章节标题、时长、学习目标、要点和互动设计。";
const STAGE1_MESSAGE: &str = "模型返回的学习目标、知识点或检索关键词不完整。";
const CHAPTER_MESSAGE: &str = "培训章节参数或生成内容无效";
const UPDATE_MESSAGE: &str = "培训任务更新内容无效";

pub fn parse_training_output(data: &str) -> Result<Value, TrainingError> {
    let stripped = strip_fences(js_trim(data));
    serde_json::from_str(&stripped)
        .map_err(|_| TrainingError::invalid("模型返回的内容无法解析为 JSON。"))
}

fn strip_fences(value: &str) -> String {
    let rest = strip_opening_fence(value);
    if let Some(index) = closing_fence_index(rest) {
        rest[..index].to_string()
    } else {
        rest.to_string()
    }
}

fn strip_opening_fence(value: &str) -> &str {
    let bytes = value.as_bytes();
    if !value.starts_with("```") {
        return value;
    }
    let mut index = 3;
    let tail = &value[index..];
    let lower = tail.as_bytes();
    if lower.len() >= 4 && lower[..4].eq_ignore_ascii_case(b"json") {
        index += 4;
    }
    while index < bytes.len() {
        let ch = value[index..].chars().next().unwrap();
        if !is_js_ws(ch) {
            break;
        }
        index += ch.len_utf8();
    }
    &value[index..]
}

fn closing_fence_index(value: &str) -> Option<usize> {
    if !value.ends_with("```") {
        return None;
    }
    let mut end = value.len() - 3;
    let chars: Vec<(usize, char)> = value.char_indices().collect();
    for (index, ch) in chars.into_iter().rev() {
        if index >= end {
            continue;
        }
        if !is_js_ws(ch) {
            break;
        }
        end = index;
    }
    Some(end)
}

pub fn validate_stage1(value: &Value) -> Result<Stage1Output, TrainingError> {
    let object = value
        .as_object()
        .ok_or_else(|| TrainingError::invalid(STAGE1_MESSAGE))?;
    Ok(Stage1Output {
        objectives: text_list(object.get("objectives"))?,
        knowledge_points: text_list(object.get("knowledgePoints"))?,
        search_keywords: text_list(object.get("searchKeywords"))?,
    })
}

fn text_list(value: Option<&Value>) -> Result<Vec<String>, TrainingError> {
    let items = value
        .and_then(Value::as_array)
        .ok_or_else(|| TrainingError::invalid(STAGE1_MESSAGE))?;
    if items.is_empty() {
        return Err(TrainingError::invalid(STAGE1_MESSAGE));
    }
    let mut out = Vec::new();
    for item in items {
        let Some(text) = item.as_str() else {
            return Err(TrainingError::invalid(STAGE1_MESSAGE));
        };
        if js_trim(text).is_empty() {
            return Err(TrainingError::invalid(STAGE1_MESSAGE));
        }
        out.push(text.to_string());
    }
    Ok(out)
}

pub fn validate_outline(output: &Stage3Output, duration: u32) -> Result<(), TrainingError> {
    let chapters = &output.outline.chapters;
    if chapters.is_empty() || !chapters.iter().all(outline_chapter_ok) {
        return Err(TrainingError::invalid(OUTLINE_MESSAGE));
    }
    let total: f64 = chapters.iter().map(|chapter| chapter.duration).sum();
    let course = duration as f64;
    if (total - course).abs() > course * 0.1 {
        return Err(TrainingError::invalid(format!(
            "各章合计 {} 分钟，与培训时长 {} 分钟相差超过 10%。",
            crate::jsutil::js_number(total),
            duration
        )));
    }
    Ok(())
}

fn outline_chapter_ok(chapter: &OutlineChapter) -> bool {
    !js_trim(&chapter.title).is_empty()
        && is_js_integer(chapter.duration)
        && chapter.duration > 0.0
        && is_text_list(&chapter.objectives)
        && is_text_list(&chapter.key_points)
        && !js_trim(&chapter.interaction).is_empty()
}

fn is_text_list(items: &[String]) -> bool {
    !items.is_empty() && items.iter().all(|item| !js_trim(item).is_empty())
}

fn is_js_integer(value: f64) -> bool {
    value.is_finite() && value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_991.0
}

pub fn normalize_update_stage3(output: &Stage3Output) -> Result<Stage3Output, TrainingError> {
    if output.outline.chapters.is_empty() {
        return Err(TrainingError::invalid(UPDATE_MESSAGE));
    }
    let mut chapters = Vec::new();
    for chapter in &output.outline.chapters {
        let title = js_trim(&chapter.title);
        if title.is_empty()
            || !chapter.duration.is_finite()
            || chapter.duration <= 0.0
            || !chapter.objectives.iter().all(|item| item_is_string(item))
        {
            return Err(TrainingError::invalid(UPDATE_MESSAGE));
        }
        if !chapter.key_points.iter().all(|item| item_is_string(item)) {
            return Err(TrainingError::invalid(UPDATE_MESSAGE));
        }
        chapters.push(OutlineChapter {
            title: title.to_string(),
            duration: chapter.duration,
            objectives: chapter.objectives.clone(),
            key_points: chapter.key_points.clone(),
            interaction: chapter.interaction.clone(),
        });
    }
    Ok(Stage3Output {
        outline: crate::types::OutlineBody { chapters },
    })
}

fn item_is_string(value: &str) -> bool {
    let _ = value;
    true
}

pub fn normalize_chapter(content: &ChapterContent) -> Result<ChapterContent, TrainingError> {
    if content.slides.is_empty() {
        return Err(TrainingError::invalid(CHAPTER_MESSAGE));
    }
    let mut slides = Vec::new();
    for slide in &content.slides {
        let title = js_trim(&slide.title);
        if title.is_empty() || slide.bullets.is_empty() {
            return Err(TrainingError::invalid(CHAPTER_MESSAGE));
        }
        let mut bullets = Vec::new();
        for bullet in &slide.bullets {
            let trimmed = js_trim(bullet);
            if trimmed.is_empty() {
                return Err(TrainingError::invalid(CHAPTER_MESSAGE));
            }
            bullets.push(trimmed.to_string());
        }
        slides.push(SlideContent {
            title: title.to_string(),
            bullets,
            speaker_note: slide.speaker_note.clone(),
            visual_description: slide.visual_description.clone(),
        });
    }
    let key_message = js_trim(&content.key_message);
    if key_message.is_empty() {
        return Err(TrainingError::invalid(CHAPTER_MESSAGE));
    }
    Ok(ChapterContent {
        slides,
        interaction: content.interaction.clone(),
        key_message: key_message.to_string(),
    })
}

pub fn chapter_from_json(value: &Value) -> Result<ChapterContent, TrainingError> {
    let object = value
        .as_object()
        .ok_or_else(|| TrainingError::invalid(CHAPTER_MESSAGE))?;
    let slides_value = object
        .get("slides")
        .and_then(Value::as_array)
        .ok_or_else(|| TrainingError::invalid(CHAPTER_MESSAGE))?;
    let mut slides = Vec::new();
    for slide in slides_value {
        let slide = slide
            .as_object()
            .ok_or_else(|| TrainingError::invalid(CHAPTER_MESSAGE))?;
        let title = slide
            .get("title")
            .and_then(Value::as_str)
            .ok_or_else(|| TrainingError::invalid(CHAPTER_MESSAGE))?;
        let bullets_value = slide
            .get("bullets")
            .and_then(Value::as_array)
            .ok_or_else(|| TrainingError::invalid(CHAPTER_MESSAGE))?;
        let mut bullets = Vec::new();
        for bullet in bullets_value {
            bullets.push(
                bullet
                    .as_str()
                    .ok_or_else(|| TrainingError::invalid(CHAPTER_MESSAGE))?
                    .to_string(),
            );
        }
        let speaker_note = slide
            .get("speakerNote")
            .and_then(Value::as_str)
            .ok_or_else(|| TrainingError::invalid(CHAPTER_MESSAGE))?;
        let visual = slide
            .get("visualDescription")
            .and_then(Value::as_str)
            .ok_or_else(|| TrainingError::invalid(CHAPTER_MESSAGE))?;
        slides.push(SlideContent {
            title: title.to_string(),
            bullets,
            speaker_note: speaker_note.to_string(),
            visual_description: visual.to_string(),
        });
    }
    let interaction = string_array(object.get("interaction"))?;
    let key_message = object
        .get("keyMessage")
        .and_then(Value::as_str)
        .ok_or_else(|| TrainingError::invalid(CHAPTER_MESSAGE))?;
    normalize_chapter(&ChapterContent {
        slides,
        interaction,
        key_message: key_message.to_string(),
    })
}

fn string_array(value: Option<&Value>) -> Result<Vec<String>, TrainingError> {
    let items = value
        .and_then(Value::as_array)
        .ok_or_else(|| TrainingError::invalid(CHAPTER_MESSAGE))?;
    items
        .iter()
        .map(|item| {
            item.as_str()
                .map(str::to_string)
                .ok_or_else(|| TrainingError::invalid(CHAPTER_MESSAGE))
        })
        .collect()
}

pub fn stage3_from_json(value: &Value) -> Result<Stage3Output, TrainingError> {
    let chapters = value
        .get("outline")
        .and_then(|outline| outline.get("chapters"))
        .and_then(Value::as_array)
        .ok_or_else(|| TrainingError::invalid(OUTLINE_MESSAGE))?;
    let mut parsed = Vec::new();
    for chapter in chapters {
        let chapter = chapter
            .as_object()
            .ok_or_else(|| TrainingError::invalid(OUTLINE_MESSAGE))?;
        let title = chapter
            .get("title")
            .and_then(Value::as_str)
            .ok_or_else(|| TrainingError::invalid(OUTLINE_MESSAGE))?;
        let duration = chapter
            .get("duration")
            .and_then(Value::as_f64)
            .ok_or_else(|| TrainingError::invalid(OUTLINE_MESSAGE))?;
        let objectives = loose_strings(chapter.get("objectives"))
            .map_err(|_| TrainingError::invalid(OUTLINE_MESSAGE))?;
        let key_points = loose_strings(chapter.get("keyPoints"))
            .map_err(|_| TrainingError::invalid(OUTLINE_MESSAGE))?;
        let interaction = chapter
            .get("interaction")
            .and_then(Value::as_str)
            .ok_or_else(|| TrainingError::invalid(OUTLINE_MESSAGE))?;
        parsed.push(OutlineChapter {
            title: title.to_string(),
            duration,
            objectives,
            key_points,
            interaction: interaction.to_string(),
        });
    }
    Ok(Stage3Output {
        outline: crate::types::OutlineBody { chapters: parsed },
    })
}

fn loose_strings(value: Option<&Value>) -> Result<Vec<String>, ()> {
    let items = value.and_then(Value::as_array).ok_or(())?;
    items
        .iter()
        .map(|item| item.as_str().map(str::to_string).ok_or(()))
        .collect()
}

pub fn validate_quiz(value: &Value) -> Result<Quiz, TrainingError> {
    let mut issues = Vec::new();
    let Some(object) = value.as_object() else {
        return quiz_error(vec![String::new()]);
    };
    reject_unknown(
        object,
        &["singleChoice", "multiChoice", "trueFalse", "caseAnalysis"],
        "",
        &mut issues,
    );
    let single = quiz_array(object, "singleChoice", &mut issues, parse_single);
    let multi = quiz_array(object, "multiChoice", &mut issues, parse_multi);
    let true_false = quiz_array(object, "trueFalse", &mut issues, parse_true_false);
    let cases = quiz_array(object, "caseAnalysis", &mut issues, parse_case);
    if issues.is_empty() {
        let counts = [
            single.as_ref().map(Vec::len),
            multi.as_ref().map(Vec::len),
            true_false.as_ref().map(Vec::len),
            cases.as_ref().map(Vec::len),
        ];
        if counts.iter().all(|count| count == &Some(0)) {
            issues.push(String::new());
        }
    }
    if !issues.is_empty() {
        return quiz_error(issues);
    }
    Ok(Quiz {
        single_choice: single.unwrap_or_default(),
        multi_choice: multi.unwrap_or_default(),
        true_false: true_false.unwrap_or_default(),
        case_analysis: cases.unwrap_or_default(),
    })
}

fn quiz_error(mut issues: Vec<String>) -> Result<Quiz, TrainingError> {
    issues.truncate(5);
    Err(TrainingError::invalid(QUIZ_MESSAGE).with_details(serde_json::json!({ "issues": issues })))
}

fn reject_unknown(
    object: &Map<String, Value>,
    allowed: &[&str],
    path: &str,
    issues: &mut Vec<String>,
) {
    if object.keys().any(|key| !allowed.contains(&key.as_str())) {
        issues.push(path.to_string());
    }
}

fn quiz_array<T>(
    object: &Map<String, Value>,
    key: &str,
    issues: &mut Vec<String>,
    parse: fn(&Value, &str, &mut Vec<String>) -> Option<T>,
) -> Option<Vec<T>> {
    let Some(value) = object.get(key) else {
        issues.push(key.to_string());
        return None;
    };
    let Some(items) = value.as_array() else {
        issues.push(key.to_string());
        return None;
    };
    let mut parsed = Vec::new();
    for (index, item) in items.iter().enumerate() {
        let path = format!("{key}.{index}");
        if let Some(item) = parse(item, &path, issues) {
            parsed.push(item);
        }
    }
    if items.len() > 40 {
        issues.push(key.to_string());
    }
    Some(parsed)
}

fn parse_single(value: &Value, path: &str, issues: &mut Vec<String>) -> Option<SingleChoice> {
    let object = expect_object(
        value,
        path,
        issues,
        &["question", "options", "answer", "explanation"],
    )?;
    let question = question_text(object.get("question"), &format!("{path}.question"), issues)?;
    let options = choice_options(
        object.get("options"),
        &format!("{path}.options"),
        issues,
        false,
    )?;
    let answer = enum_answer(
        object.get("answer"),
        &format!("{path}.answer"),
        issues,
        &["A", "B", "C", "D"],
    )?;
    let explanation = question_text(
        object.get("explanation"),
        &format!("{path}.explanation"),
        issues,
    )?;
    Some(SingleChoice {
        question,
        options,
        answer,
        explanation,
    })
}

fn parse_multi(value: &Value, path: &str, issues: &mut Vec<String>) -> Option<MultiChoice> {
    let object = expect_object(
        value,
        path,
        issues,
        &["question", "options", "answer", "explanation"],
    )?;
    let question = question_text(object.get("question"), &format!("{path}.question"), issues)?;
    let options = multi_options(object.get("options"), &format!("{path}.options"), issues)?;
    let answer = multi_answer(object.get("answer"), &format!("{path}.answer"), issues)?;
    let explanation = question_text(
        object.get("explanation"),
        &format!("{path}.explanation"),
        issues,
    )?;
    Some(MultiChoice {
        question,
        options,
        answer,
        explanation,
    })
}

fn parse_true_false(value: &Value, path: &str, issues: &mut Vec<String>) -> Option<TrueFalse> {
    let object = expect_object(value, path, issues, &["statement", "answer", "explanation"])?;
    let statement = question_text(
        object.get("statement"),
        &format!("{path}.statement"),
        issues,
    )?;
    let answer = match object.get("answer") {
        Some(Value::Bool(answer)) => Some(*answer),
        _ => {
            issues.push(format!("{path}.answer"));
            None
        }
    }?;
    let explanation = question_text(
        object.get("explanation"),
        &format!("{path}.explanation"),
        issues,
    )?;
    Some(TrueFalse {
        statement,
        answer,
        explanation,
    })
}

fn parse_case(value: &Value, path: &str, issues: &mut Vec<String>) -> Option<CaseAnalysis> {
    let object = expect_object(
        value,
        path,
        issues,
        &["scenario", "questions", "referenceAnswer"],
    )?;
    let scenario = question_text(object.get("scenario"), &format!("{path}.scenario"), issues)?;
    let questions = question_list(
        object.get("questions"),
        &format!("{path}.questions"),
        issues,
        1,
        10,
    )?;
    let reference_answer = question_text(
        object.get("referenceAnswer"),
        &format!("{path}.referenceAnswer"),
        issues,
    )?;
    Some(CaseAnalysis {
        scenario,
        questions,
        reference_answer,
    })
}

fn expect_object<'a>(
    value: &'a Value,
    path: &str,
    issues: &mut Vec<String>,
    allowed: &[&str],
) -> Option<&'a Map<String, Value>> {
    let Some(object) = value.as_object() else {
        issues.push(path.to_string());
        return None;
    };
    reject_unknown(object, allowed, path, issues);
    for key in allowed {
        if !object.contains_key(*key) {
            issues.push(format!("{path}.{key}"));
        }
    }
    Some(object)
}

fn question_text(value: Option<&Value>, path: &str, issues: &mut Vec<String>) -> Option<String> {
    let Some(text) = value.and_then(Value::as_str) else {
        issues.push(path.to_string());
        return None;
    };
    let trimmed = js_trim(text);
    let len = utf16_len(trimmed);
    if !(1..=4000).contains(&len) {
        issues.push(path.to_string());
        return None;
    }
    Some(trimmed.to_string())
}

fn choice_options(
    value: Option<&Value>,
    path: &str,
    issues: &mut Vec<String>,
    _multi: bool,
) -> Option<ChoiceOptions> {
    let object = expect_object(value?, path, issues, &["A", "B", "C", "D"])?;
    Some(ChoiceOptions {
        a: question_text(object.get("A"), &format!("{path}.A"), issues)?,
        b: question_text(object.get("B"), &format!("{path}.B"), issues)?,
        c: question_text(object.get("C"), &format!("{path}.C"), issues)?,
        d: question_text(object.get("D"), &format!("{path}.D"), issues)?,
    })
}

fn multi_options(
    value: Option<&Value>,
    path: &str,
    issues: &mut Vec<String>,
) -> Option<MultiOptions> {
    let object = expect_object(value?, path, issues, &["A", "B", "C", "D", "E"])?;
    Some(MultiOptions {
        a: question_text(object.get("A"), &format!("{path}.A"), issues)?,
        b: question_text(object.get("B"), &format!("{path}.B"), issues)?,
        c: question_text(object.get("C"), &format!("{path}.C"), issues)?,
        d: question_text(object.get("D"), &format!("{path}.D"), issues)?,
        e: question_text(object.get("E"), &format!("{path}.E"), issues)?,
    })
}

fn enum_answer(
    value: Option<&Value>,
    path: &str,
    issues: &mut Vec<String>,
    allowed: &[&str],
) -> Option<String> {
    let Some(text) = value.and_then(Value::as_str) else {
        issues.push(path.to_string());
        return None;
    };
    if !allowed.contains(&text) {
        issues.push(path.to_string());
        return None;
    }
    Some(text.to_string())
}

fn multi_answer(
    value: Option<&Value>,
    path: &str,
    issues: &mut Vec<String>,
) -> Option<Vec<String>> {
    let Some(items) = value.and_then(Value::as_array) else {
        issues.push(path.to_string());
        return None;
    };
    let mut answers = Vec::new();
    for (index, item) in items.iter().enumerate() {
        if let Some(answer) = enum_answer(
            Some(item),
            &format!("{path}.{index}"),
            issues,
            &["A", "B", "C", "D", "E"],
        ) {
            answers.push(answer);
        }
    }
    if !(2..=5).contains(&items.len()) {
        issues.push(path.to_string());
    } else if answers.len() == items.len()
        && answers
            .iter()
            .collect::<std::collections::HashSet<_>>()
            .len()
            != answers.len()
    {
        issues.push(path.to_string());
    }
    if answers.len() == items.len()
        && (2..=5).contains(&items.len())
        && answers
            .iter()
            .collect::<std::collections::HashSet<_>>()
            .len()
            == answers.len()
    {
        Some(answers)
    } else {
        None
    }
}

fn question_list(
    value: Option<&Value>,
    path: &str,
    issues: &mut Vec<String>,
    min: usize,
    max: usize,
) -> Option<Vec<String>> {
    let Some(items) = value.and_then(Value::as_array) else {
        issues.push(path.to_string());
        return None;
    };
    let mut questions = Vec::new();
    for (index, item) in items.iter().enumerate() {
        if let Some(question) = question_text(Some(item), &format!("{path}.{index}"), issues) {
            questions.push(question);
        }
    }
    if items.len() < min || items.len() > max {
        issues.push(path.to_string());
        return None;
    }
    if questions.len() == items.len() {
        Some(questions)
    } else {
        None
    }
}

pub fn normalize_export_outline(
    chapters: &[OutlineChapter],
) -> Result<Vec<OutlineChapter>, TrainingError> {
    if chapters.is_empty() || chapters.len() > 64 {
        return Err(TrainingError::invalid(
            "培训大纲或章节内容不完整，请检查后重新导出",
        ));
    }
    let mut out = Vec::new();
    for chapter in chapters {
        let title = title_text(&chapter.title)?;
        if !chapter.duration.is_finite() || chapter.duration <= 0.0 || chapter.duration > 240.0 {
            return Err(TrainingError::invalid(
                "培训大纲或章节内容不完整，请检查后重新导出",
            ));
        }
        out.push(OutlineChapter {
            title,
            duration: chapter.duration,
            objectives: text_list_limited(&chapter.objectives)?,
            key_points: text_list_limited(&chapter.key_points)?,
            interaction: long_text(&chapter.interaction)?,
        });
    }
    Ok(out)
}

pub fn normalize_export_chapters(
    chapters: &[ChapterContent],
) -> Result<Vec<ChapterContent>, TrainingError> {
    if chapters.is_empty() || chapters.len() > 64 {
        return Err(TrainingError::invalid(
            "培训大纲或章节内容不完整，请检查后重新导出",
        ));
    }
    let mut out = Vec::new();
    for chapter in chapters {
        if chapter.slides.is_empty() || chapter.slides.len() > 100 {
            return Err(TrainingError::invalid(
                "培训大纲或章节内容不完整，请检查后重新导出",
            ));
        }
        let mut slides = Vec::new();
        for slide in &chapter.slides {
            let bullets = text_list_limited(&slide.bullets)?;
            if bullets.is_empty() {
                return Err(TrainingError::invalid(
                    "培训大纲或章节内容不完整，请检查后重新导出",
                ));
            }
            slides.push(SlideContent {
                title: title_text(&slide.title)?,
                bullets,
                speaker_note: long_text(&slide.speaker_note)?,
                visual_description: long_text(&slide.visual_description)?,
            });
        }
        out.push(ChapterContent {
            slides,
            interaction: text_list_limited(&chapter.interaction)?,
            key_message: long_text(&chapter.key_message)?,
        });
    }
    Ok(out)
}

pub fn export_topic(topic: &str) -> Result<String, TrainingError> {
    let trimmed = js_trim(topic);
    let len = utf16_len(trimmed);
    if !(1..=1000).contains(&len) {
        return Err(TrainingError::invalid("培训主题超出导出支持的长度或为空"));
    }
    Ok(trimmed.to_string())
}

fn title_text(value: &str) -> Result<String, TrainingError> {
    let trimmed = js_trim(value);
    let len = utf16_len(trimmed);
    if !(1..=1000).contains(&len) {
        return Err(TrainingError::invalid(
            "培训大纲或章节内容不完整，请检查后重新导出",
        ));
    }
    Ok(trimmed.to_string())
}

fn long_text(value: &str) -> Result<String, TrainingError> {
    let trimmed = js_trim(value);
    if utf16_len(trimmed) > 12_000 {
        return Err(TrainingError::invalid(
            "培训大纲或章节内容不完整，请检查后重新导出",
        ));
    }
    Ok(trimmed.to_string())
}

fn text_list_limited(items: &[String]) -> Result<Vec<String>, TrainingError> {
    if items.len() > 60 {
        return Err(TrainingError::invalid(
            "培训大纲或章节内容不完整，请检查后重新导出",
        ));
    }
    items
        .iter()
        .map(|item| {
            let trimmed = long_text(item)?;
            if trimmed.is_empty() {
                return Err(TrainingError::invalid(
                    "培训大纲或章节内容不完整，请检查后重新导出",
                ));
            }
            Ok(trimmed)
        })
        .collect()
}

pub fn normalize_update_stage4(output: &Stage4Output) -> Result<Stage4Output, TrainingError> {
    if output.chapters.is_empty() {
        return Err(TrainingError::invalid(UPDATE_MESSAGE));
    }
    let mut chapters = Vec::new();
    for chapter in &output.chapters {
        chapters
            .push(normalize_chapter(chapter).map_err(|_| TrainingError::invalid(UPDATE_MESSAGE))?);
    }
    Ok(Stage4Output { chapters })
}
