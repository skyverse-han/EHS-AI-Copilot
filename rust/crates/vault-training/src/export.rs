use crate::error::TrainingError;
use crate::jsutil::{js_number, stringify_pretty};
use crate::text::{clean_text, markdown_text, wrap_lines, xml_escape};
use crate::types::{ChapterContent, OutlineChapter, TrainingJob};
use crate::validate::{
    export_topic, normalize_export_chapters, normalize_export_outline, validate_quiz,
};
use serde_json::Value;
use std::io::{Cursor, Write};
use zip::write::FileOptions;
use zip::{CompressionMethod, ZipWriter};

const BACKGROUND: &str = "FAF7F2";
const INK: &str = "252B27";
const MUTED: &str = "4D5850";
const ACCENT: &str = "A64227";
const DIVIDER: &str = "DED7CD";
const COVER: &str = "EDE7DD";
const FONT: &str = "Microsoft YaHei";

struct Page {
    section: String,
    title: String,
    items: Vec<String>,
    notes: String,
    opener: bool,
}

struct Block {
    lines: Vec<String>,
    bullet: bool,
}

struct BuiltSlide {
    xml: String,
    notes: String,
}

pub fn generate_training_package(
    job: &TrainingJob,
    quiz: &Value,
) -> Result<Vec<u8>, TrainingError> {
    let parsed = validate_quiz(quiz)?;
    let outline = job
        .stage3_output
        .as_ref()
        .map(|output| output.outline.chapters.as_slice())
        .unwrap_or(&[]);
    let chapters = job
        .stage4_output
        .as_ref()
        .map(|output| output.chapters.as_slice())
        .unwrap_or(&[]);
    let outline = normalize_export_outline(outline)
        .map_err(|_| TrainingError::invalid("培训大纲或章节内容不完整，请检查后重新导出"))?;
    let chapters = normalize_export_chapters(chapters)
        .map_err(|_| TrainingError::invalid("培训大纲或章节内容不完整，请检查后重新导出"))?;
    if outline.len() != chapters.len() {
        return Err(TrainingError::invalid(
            "培训大纲或章节内容不完整，请检查后重新导出",
        ));
    }
    let topic = export_topic(&job.input.topic)?;
    let (slides, script) = render_course(job, &topic, &outline, &chapters)?;
    let deck = package_pptx(&topic, &slides)?;
    let quiz_json = stringify_pretty(
        &serde_json::to_value(&parsed).map_err(|_| TrainingError::invalid("无法生成培训课件"))?,
    );
    zip_files(&[
        ("课件.pptx", deck.as_slice()),
        ("讲稿.md", format!("{}\n", script.join("\n")).as_bytes()),
        ("题库.json", quiz_json.as_bytes()),
    ])
}

fn render_course(
    job: &TrainingJob,
    topic: &str,
    outline: &[OutlineChapter],
    chapters: &[ChapterContent],
) -> Result<(Vec<BuiltSlide>, Vec<String>), TrainingError> {
    let audience = job.input.audience.label();
    let course_details = format!(
        "培训对象：{audience}  ·  计划时长：{} 分钟",
        job.input.duration
    );
    let mut slides = Vec::new();
    let mut page_number = 0_u32;
    let mut script = vec![
        format!("# {}", markdown_text(topic)),
        String::new(),
        course_details.clone(),
        String::new(),
        "## 授课准备清单".into(),
        String::new(),
        "- [ ] 核对现场流程、操作要求与本地法规摘录。".into(),
        "- [ ] 准备章节互动和演示所需的物品。".into(),
        "- [ ] 备好题库、参考答案和培训记录。".into(),
    ];
    add_page(
        &mut slides,
        &mut page_number,
        &Page {
            section: "安全培训".into(),
            title: topic.into(),
            items: vec![course_details],
            notes: "介绍培训对象、课程目标和时间安排。结合现场工作说明课程主题。".into(),
            opener: true,
        },
    )?;
    for (index, chapter) in chapters.iter().enumerate() {
        let guide = &outline[index];
        let section = format!("第 {} 章", index + 1);
        script.push(String::new());
        script.push(format!("## {section}　{}", markdown_text(&guide.title)));
        script.push(String::new());
        script.push(format!("建议时长：{} 分钟", js_number(guide.duration)));
        let mut outline_notes = vec![format!("本章建议时长：{} 分钟", js_number(guide.duration))];
        outline_notes.extend(
            guide
                .key_points
                .iter()
                .map(|point| format!("讲授要点：{point}")),
        );
        if !guide.interaction.is_empty() {
            outline_notes.push(format!("互动设计：{}", guide.interaction));
        }
        let items = if guide.objectives.is_empty() {
            guide.key_points.clone()
        } else {
            guide.objectives.clone()
        };
        add_page(
            &mut slides,
            &mut page_number,
            &Page {
                section: section.clone(),
                title: guide.title.clone(),
                items,
                notes: outline_notes.join("\n"),
                opener: true,
            },
        )?;
        script.push(String::new());
        script.extend(
            guide
                .objectives
                .iter()
                .map(|item| format!("- 学习目标：{}", markdown_text(item))),
        );
        script.extend(
            outline_notes
                .iter()
                .skip(1)
                .map(|item| format!("- {}", markdown_text(item))),
        );
        for slide in &chapter.slides {
            let mut notes = vec![if slide.speaker_note.is_empty() {
                "结合本页要点讲解，并联系现场操作。".to_string()
            } else {
                slide.speaker_note.clone()
            }];
            if !slide.visual_description.is_empty() {
                notes.push(format!("视觉辅助建议：{}", slide.visual_description));
            }
            let notes = notes.join("\n");
            add_page(
                &mut slides,
                &mut page_number,
                &Page {
                    section: section.clone(),
                    title: slide.title.clone(),
                    items: slide.bullets.clone(),
                    notes: notes.clone(),
                    opener: false,
                },
            )?;
            script.push(String::new());
            script.push(format!("### {}", markdown_text(&slide.title)));
            script.push(String::new());
            script.extend(
                slide
                    .bullets
                    .iter()
                    .map(|bullet| format!("- {}", markdown_text(bullet))),
            );
            script.push(String::new());
            script.extend(notes.split('\n').map(markdown_text));
        }
        if !chapter.interaction.is_empty() || !chapter.key_message.is_empty() {
            let mut items = chapter.interaction.clone();
            if !chapter.key_message.is_empty() {
                items.push(format!("核心记忆点：{}", chapter.key_message));
            }
            add_page(
                &mut slides,
                &mut page_number,
                &Page {
                    section: section.clone(),
                    title: "回顾与互动".into(),
                    items: items.clone(),
                    notes: "邀请参训人员联系现场操作作答，并回顾本章核心要点。".into(),
                    opener: false,
                },
            )?;
            script.push(String::new());
            script.push("### 回顾与互动".into());
            script.push(String::new());
            script.extend(
                items
                    .iter()
                    .map(|item| format!("- {}", markdown_text(item))),
            );
        }
    }
    script.push(String::new());
    script.push("## 培训来源".into());
    script.push(String::new());
    if let Some(source) = &job.source_snapshot {
        let label = source.source.kind_label();
        let source_id = format!("{label}编号：{}", source.source.id_text());
        let title = if source.title.is_empty() {
            label.to_string()
        } else {
            source.title.clone()
        };
        add_page(
            &mut slides,
            &mut page_number,
            &Page {
                section: "培训来源".into(),
                title: title.clone(),
                items: vec![source_id.clone(), source.description.clone()],
                notes: "企业内部培训来源快照。".into(),
                opener: true,
            },
        )?;
        script.push(format!("### {}", markdown_text(&title)));
        script.push(String::new());
        script.push(markdown_text(&source_id));
        script.push(String::new());
        script.push(markdown_text(&source.description));
        script.push(String::new());
    }
    if let Some(scope) = job
        .stage2_output
        .as_ref()
        .and_then(|output| output.regulation_scope.as_ref())
    {
        let as_of = format!("法规依据日期：{}", scope.as_of);
        let note = scope
            .reason
            .as_ref()
            .filter(|reason| !reason.is_empty())
            .map(|reason| format!("选用理由：{reason}"));
        let files: Vec<String> = scope
            .files
            .iter()
            .map(|file| {
                format!(
                    "{} · {}（文件 ID：{}）",
                    file.title,
                    file.display_label(),
                    file.file_id
                )
            })
            .collect();
        let mut items = vec![as_of.clone(), format!("选用法规 {} 份", files.len())];
        if let Some(note) = &note {
            items.push(note.clone());
        }
        add_page(
            &mut slides,
            &mut page_number,
            &Page {
                section: "培训来源".into(),
                title: "法规依据".into(),
                items,
                notes: files.join("\n"),
                opener: false,
            },
        )?;
        script.push("### 法规依据".into());
        script.push(String::new());
        script.push(markdown_text(&as_of));
        script.push(String::new());
        if let Some(note) = note {
            script.push(markdown_text(&note));
            script.push(String::new());
        }
        script.extend(
            files
                .iter()
                .map(|value| format!("- {}", markdown_text(value))),
        );
        script.push(String::new());
    }
    let references: Vec<_> = job
        .stage2_output
        .as_ref()
        .map(|output| {
            output
                .regulations
                .iter()
                .filter(|item| item.is_verified())
                .collect()
        })
        .unwrap_or_default();
    if references.is_empty() {
        let no_references = "本次培训没有已核实的本地法规摘录。";
        add_page(
            &mut slides,
            &mut page_number,
            &Page {
                section: "培训来源".into(),
                title: "本地法规资料".into(),
                items: vec![no_references.into()],
                notes: no_references.into(),
                opener: false,
            },
        )?;
        script.push(no_references.into());
    }
    for reference in references {
        let title = [reference.name.as_str(), reference.article.as_str()]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("　");
        let mut metadata = Vec::new();
        if let Some(file_id) = reference
            .regulation_file_id
            .as_ref()
            .filter(|id| !id.is_empty())
        {
            metadata.push(format!("文件 ID：{file_id}"));
        }
        metadata.push(format!(
            "条款 ID：{}",
            reference.article_id.as_deref().unwrap_or("")
        ));
        metadata.push(format!(
            "内容哈希：{}",
            reference.content_hash.as_deref().unwrap_or("")
        ));
        add_page(
            &mut slides,
            &mut page_number,
            &Page {
                section: "本地法规摘录".into(),
                title: title.clone(),
                items: vec![reference.summary.clone()],
                notes: metadata.join("\n"),
                opener: false,
            },
        )?;
        script.push(format!("### {}", markdown_text(&title)));
        script.push(String::new());
        script.push(markdown_text(&reference.summary));
        script.push(String::new());
        script.extend(
            metadata
                .iter()
                .map(|value| format!("- {}", markdown_text(value))),
        );
        script.push(String::new());
    }
    Ok((slides, script))
}

fn add_page(
    slides: &mut Vec<BuiltSlide>,
    page_number: &mut u32,
    page: &Page,
) -> Result<(), TrainingError> {
    let title_lines = wrap_lines(&page.title, 23.0);
    let title = if title_lines.len() > 2 {
        format!("{}\n{}…", title_lines[0], title_lines[1])
    } else {
        title_lines.join("\n")
    };
    let mut items = Vec::new();
    if title_lines.len() > 2 {
        items.push(page.title.clone());
    }
    items.extend(page.items.iter().cloned());
    let mut groups = Vec::new();
    for item in items {
        let lines = wrap_lines(&item, 31.0);
        let mut index = 0;
        while index < lines.len() {
            let end = (index + 3).min(lines.len());
            groups.push(Block {
                lines: lines[index..end].to_vec(),
                bullet: index == 0,
            });
            index = end;
        }
    }
    let mut parts: Vec<Vec<Block>> = vec![Vec::new()];
    let mut space = 0.0;
    for group in groups {
        let size = 0.43 * group.lines.len() as f64 + 0.24;
        if space + size > 3.8 {
            parts.push(Vec::new());
            space = 0.0;
        }
        let last = parts.len() - 1;
        parts[last].push(group);
        space += size;
    }
    for (index, part) in parts.iter().enumerate() {
        *page_number += 1;
        if *page_number > 400 {
            return Err(TrainingError::invalid(
                "课件拆页后超过 400 页，请精简培训内容",
            ));
        }
        let section = if parts.len() > 1 {
            format!("{}  ·  {}/{}", page.section, index + 1, parts.len())
        } else {
            page.section.clone()
        };
        let notes = if index == 0 {
            clean_text(&page.notes)
        } else {
            clean_text(&format!("接续上一页：{}", page.title))
        };
        slides.push(BuiltSlide {
            xml: slide_xml(page.opener, &section, &title, part, *page_number),
            notes,
        });
    }
    Ok(())
}

fn slide_xml(
    opener: bool,
    section: &str,
    title: &str,
    groups: &[Block],
    page_number: u32,
) -> String {
    let mut shapes = String::new();
    let mut id = 2_u32;
    if opener {
        shapes.push_str(&rect(id, "封面", 0.0, 0.0, 13.333, 2.55, COVER));
        id += 1;
    }
    shapes.push_str(&rect(id, "强调", 0.82, 0.56, 0.32, 0.06, ACCENT));
    id += 1;
    shapes.push_str(&text_box(
        id, "章节", 1.27, 0.42, 10.9, 0.33, 13, true, ACCENT, "l", 0, "t", section,
    ));
    id += 1;
    shapes.push_str(&text_box(
        id, "标题", 0.82, 0.95, 11.65, 1.38, 32, true, INK, "l", 40, "t", title,
    ));
    id += 1;
    let mut y = if opener { 2.94 } else { 2.52 };
    for group in groups {
        if group.bullet {
            shapes.push_str(&rect(id, "要点", 0.87, y + 0.13, 0.075, 0.075, ACCENT));
            id += 1;
        }
        let height = 0.43 * group.lines.len() as f64 + 0.12;
        shapes.push_str(&text_box(
            id,
            "正文",
            1.13,
            y,
            11.28,
            height,
            20,
            false,
            INK,
            "l",
            29,
            "t",
            &group.lines.join("\n"),
        ));
        id += 1;
        y += 0.43 * group.lines.len() as f64 + 0.24;
    }
    shapes.push_str(&rect(id, "分隔", 0.82, 6.91, 11.65, 0.013, DIVIDER));
    id += 1;
    shapes.push_str(&text_box(
        id,
        "页码",
        11.61,
        7.02,
        0.86,
        0.26,
        11,
        false,
        MUTED,
        "r",
        0,
        "t",
        &page_number.to_string(),
    ));
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="{BACKGROUND}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>
<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
{shapes}
</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>"#
    )
}

fn notes_xml(notes: &str) -> String {
    let body = paragraphs(notes, 12, false, INK, "l", 0);
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
<p:cSld><p:spTree>
<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
<p:sp><p:nvSpPr><p:cNvPr id="2" name="备注"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/>
<p:txBody><a:bodyPr/><a:lstStyle/>{body}</p:txBody></p:sp>
</p:spTree></p:cSld></p:notes>"#
    )
}

fn rect(id: u32, name: &str, x: f64, y: f64, w: f64, h: f64, fill: &str) -> String {
    format!(
        r#"<p:sp><p:nvSpPr><p:cNvPr id="{id}" name="{name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="{fill}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="zh-CN"/></a:p></p:txBody></p:sp>"#,
        x = emu(x),
        y = emu(y),
        w = emu(w),
        h = emu(h),
    )
}

fn text_box(
    id: u32,
    name: &str,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    font_pt: u32,
    bold: bool,
    color: &str,
    align: &str,
    line_pt: u32,
    anchor: &str,
    text: &str,
) -> String {
    let body = paragraphs(text, font_pt, bold, color, align, line_pt);
    format!(
        r#"<p:sp><p:nvSpPr><p:cNvPr id="{id}" name="{name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" anchor="{anchor}"/><a:lstStyle/>{body}</p:txBody></p:sp>"#,
        x = emu(x),
        y = emu(y),
        w = emu(w),
        h = emu(h),
    )
}

fn paragraphs(
    text: &str,
    font_pt: u32,
    bold: bool,
    color: &str,
    align: &str,
    line_pt: u32,
) -> String {
    let lines: Vec<&str> = if text.is_empty() {
        vec![""]
    } else {
        text.split('\n').collect()
    };
    let mut out = String::new();
    for line in lines {
        out.push_str("<a:p>");
        if align != "l" || line_pt > 0 {
            out.push_str("<a:pPr");
            if align != "l" {
                out.push_str(&format!(" algn=\"{align}\""));
            }
            out.push('>');
            if line_pt > 0 {
                out.push_str(&format!(
                    "<a:lnSpc><a:spcPts val=\"{}\"/></a:lnSpc>",
                    line_pt * 100
                ));
            }
            out.push_str("</a:pPr>");
        }
        out.push_str(&format!(
            "<a:r><a:rPr lang=\"zh-CN\" sz=\"{}\" b=\"{}\" dirty=\"0\"><a:solidFill><a:srgbClr val=\"{color}\"/></a:solidFill><a:latin typeface=\"{FONT}\"/><a:ea typeface=\"{FONT}\"/><a:cs typeface=\"{FONT}\"/></a:rPr><a:t>{}</a:t></a:r></a:p>",
            font_pt * 100,
            if bold { "1" } else { "0" },
            xml_escape(line),
        ));
    }
    out
}

fn emu(inches: f64) -> i64 {
    (inches * 914_400.0).round() as i64
}

fn package_pptx(topic: &str, slides: &[BuiltSlide]) -> Result<Vec<u8>, TrainingError> {
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    files.push((
        "[Content_Types].xml".into(),
        content_types(slides.len()).into_bytes(),
    ));
    files.push(("_rels/.rels".into(), ROOT_RELS.as_bytes().to_vec()));
    files.push(("docProps/core.xml".into(), core_xml(topic).into_bytes()));
    files.push((
        "docProps/app.xml".into(),
        app_xml(slides.len()).into_bytes(),
    ));
    files.push((
        "ppt/presentation.xml".into(),
        presentation_xml(slides.len()).into_bytes(),
    ));
    files.push((
        "ppt/_rels/presentation.xml.rels".into(),
        presentation_rels(slides.len()).into_bytes(),
    ));
    files.push((
        "ppt/slideMasters/slideMaster1.xml".into(),
        SLIDE_MASTER.as_bytes().to_vec(),
    ));
    files.push((
        "ppt/slideMasters/_rels/slideMaster1.xml.rels".into(),
        SLIDE_MASTER_RELS.as_bytes().to_vec(),
    ));
    files.push((
        "ppt/slideLayouts/slideLayout1.xml".into(),
        SLIDE_LAYOUT.as_bytes().to_vec(),
    ));
    files.push((
        "ppt/slideLayouts/_rels/slideLayout1.xml.rels".into(),
        SLIDE_LAYOUT_RELS.as_bytes().to_vec(),
    ));
    files.push((
        "ppt/notesMasters/notesMaster1.xml".into(),
        NOTES_MASTER.as_bytes().to_vec(),
    ));
    files.push((
        "ppt/notesMasters/_rels/notesMaster1.xml.rels".into(),
        NOTES_MASTER_RELS.as_bytes().to_vec(),
    ));
    files.push(("ppt/theme/theme1.xml".into(), THEME.as_bytes().to_vec()));
    for (index, slide) in slides.iter().enumerate() {
        let number = index + 1;
        files.push((
            format!("ppt/slides/slide{number}.xml"),
            slide.xml.clone().into_bytes(),
        ));
        files.push((
            format!("ppt/slides/_rels/slide{number}.xml.rels"),
            slide_rels(number).into_bytes(),
        ));
        files.push((
            format!("ppt/notesSlides/notesSlide{number}.xml"),
            notes_xml(&slide.notes).into_bytes(),
        ));
        files.push((
            format!("ppt/notesSlides/_rels/notesSlide{number}.xml.rels"),
            notes_rels(number).into_bytes(),
        ));
    }
    let borrowed: Vec<(&str, &[u8])> = files
        .iter()
        .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
        .collect();
    zip_files(&borrowed)
}

fn zip_files(files: &[(&str, &[u8])]) -> Result<Vec<u8>, TrainingError> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in files {
        let options = FileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .compression_level(Some(6));
        writer
            .start_file(*name, options)
            .map_err(|_| TrainingError::invalid("无法生成培训课件"))?;
        writer
            .write_all(bytes)
            .map_err(|_| TrainingError::invalid("无法生成培训课件"))?;
    }
    writer
        .finish()
        .map(|cursor| cursor.into_inner())
        .map_err(|_| TrainingError::invalid("无法生成培训课件"))
}

fn content_types(count: usize) -> String {
    let mut out = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"/>
<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
"#,
    );
    for number in 1..=count {
        out.push_str(&format!("<Override PartName=\"/ppt/slides/slide{number}.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.presentationml.slide+xml\"/>\n"));
        out.push_str(&format!("<Override PartName=\"/ppt/notesSlides/notesSlide{number}.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml\"/>\n"));
    }
    out.push_str("</Types>");
    out
}

fn core_xml(topic: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{}</dc:title><dc:subject>安全培训课件</dc:subject></cp:coreProperties>"#,
        xml_escape(&clean_text(topic))
    )
}

fn app_xml(count: usize) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>ComplianceVault</Application><Slides>{count}</Slides></Properties>"#
    )
}

fn presentation_xml(count: usize) -> String {
    let mut slides = String::new();
    for index in 0..count {
        slides.push_str(&format!(
            "<p:sldId id=\"{}\" r:id=\"rId{}\"/>",
            256 + index,
            index + 3
        ));
    }
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst><p:sldIdLst>{slides}</p:sldIdLst><p:sldSz cx="12161520" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>"#
    )
}

fn presentation_rels(count: usize) -> String {
    let mut out = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="notesMasters/notesMaster1.xml"/>
"#,
    );
    for number in 1..=count {
        out.push_str(&format!(
            "<Relationship Id=\"rId{}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide\" Target=\"slides/slide{number}.xml\"/>\n",
            number + 2
        ));
    }
    out.push_str("</Relationships>");
    out
}

fn slide_rels(number: usize) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide{number}.xml"/>
</Relationships>"#
    )
}

fn notes_rels(number: usize) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="../notesMasters/notesMaster1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide{number}.xml"/>
</Relationships>"#
    )
}

const ROOT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>"#;

const SLIDE_MASTER_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>"#;

const SLIDE_LAYOUT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>"#;

const NOTES_MASTER_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>"#;

const SLIDE_MASTER: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>"#;

const SLIDE_LAYOUT: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank"><p:cSld name="空白"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld></p:sldLayout>"#;

const NOTES_MASTER: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notesMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/></p:notesMaster>"#;

const THEME: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="ComplianceVault"><a:themeElements><a:clrScheme name="ComplianceVault"><a:dk1><a:srgbClr val="252B27"/></a:dk1><a:lt1><a:srgbClr val="FAF7F2"/></a:lt1><a:dk2><a:srgbClr val="4D5850"/></a:dk2><a:lt2><a:srgbClr val="EDE7DD"/></a:lt2><a:accent1><a:srgbClr val="A64227"/></a:accent1><a:accent2><a:srgbClr val="DED7CD"/></a:accent2><a:accent3><a:srgbClr val="252B27"/></a:accent3><a:accent4><a:srgbClr val="4D5850"/></a:accent4><a:accent5><a:srgbClr val="A64227"/></a:accent5><a:accent6><a:srgbClr val="FAF7F2"/></a:accent6><a:hlink><a:srgbClr val="A64227"/></a:hlink><a:folHlink><a:srgbClr val="4D5850"/></a:folHlink></a:clrScheme><a:fontScheme name="ComplianceVault"><a:majorFont><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Microsoft YaHei"/></a:majorFont><a:minorFont><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Microsoft YaHei"/></a:minorFont></a:fontScheme><a:fmtScheme name="ComplianceVault"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>"#;
