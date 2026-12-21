pub const STEP1_SYSTEM_PROMPT: &str = include_str!("../prompts/step1_company.txt");
pub const STEP2_SYSTEM_PROMPT: &str = include_str!("../prompts/step2_activities.txt");
pub const STEP3_SYSTEM_PROMPT: &str = include_str!("../prompts/step3_risk_eval.txt");
pub const STEP4_SYSTEM_PROMPT: &str = include_str!("../prompts/step4_controls.txt");
pub const STEP5_SYSTEM_PROMPT: &str = include_str!("../prompts/step5_inspection.txt");

#[derive(Debug, Clone)]
pub struct PromptCompany {
    pub industry: String,
    pub scale: String,
    pub process_desc: String,
    pub special_equipment: Vec<String>,
    pub chemicals: Vec<String>,
    pub risk_tags: Vec<String>,
}

fn replace_once(template: &str, key: &str, value: &str) -> String {
    match template.find(key) {
        Some(index) => {
            let mut out = String::with_capacity(template.len() + value.len());
            out.push_str(&template[..index]);
            out.push_str(value);
            out.push_str(&template[index + key.len()..]);
            out
        }
        None => template.to_string(),
    }
}

fn list_or(items: &[String], empty: &str) -> String {
    if items.is_empty() {
        empty.to_string()
    } else {
        items.join("、")
    }
}

fn text_or<'a>(value: &'a str, empty: &'a str) -> &'a str {
    if value.is_empty() {
        empty
    } else {
        value
    }
}

pub fn build_step1_prompt(company: &PromptCompany) -> String {
    let mut prompt = STEP1_SYSTEM_PROMPT.to_string();
    prompt = replace_once(&prompt, "{industry}", &company.industry);
    prompt = replace_once(&prompt, "{scale}", &company.scale);
    prompt = replace_once(
        &prompt,
        "{processDesc}",
        text_or(&company.process_desc, "未提供"),
    );
    prompt = replace_once(
        &prompt,
        "{specialEquipment}",
        &list_or(&company.special_equipment, "无"),
    );
    replace_once(&prompt, "{chemicals}", &list_or(&company.chemicals, "无"))
}

pub fn build_step2_prompt(company: &PromptCompany) -> String {
    let prompt = build_step1_fields(STEP2_SYSTEM_PROMPT, company);
    replace_once(&prompt, "{riskTags}", &list_or(&company.risk_tags, "无"))
}

fn build_step1_fields(template: &str, company: &PromptCompany) -> String {
    let mut prompt = template.to_string();
    prompt = replace_once(&prompt, "{industry}", &company.industry);
    prompt = replace_once(&prompt, "{scale}", &company.scale);
    prompt = replace_once(
        &prompt,
        "{processDesc}",
        text_or(&company.process_desc, "未提供"),
    );
    prompt = replace_once(
        &prompt,
        "{specialEquipment}",
        &list_or(&company.special_equipment, "无"),
    );
    replace_once(&prompt, "{chemicals}", &list_or(&company.chemicals, "无"))
}

pub fn build_step3_prompt(
    company: &PromptCompany,
    activity_name: &str,
    activity_type: &str,
) -> String {
    let mut prompt = build_step1_fields(STEP3_SYSTEM_PROMPT, company);
    prompt = replace_once(&prompt, "{riskTags}", &list_or(&company.risk_tags, "无"));
    prompt = replace_once(&prompt, "{activityName}", activity_name);
    let label = match activity_type {
        "regular" => "常规作业",
        "unusual" => "非常规作业",
        "emergency" => "紧急作业",
        other => other,
    };
    replace_once(&prompt, "{activityType}", label)
}

fn js_number_or_dash(value: Option<f64>) -> String {
    match value {
        Some(number) if number != 0.0 => {
            if number.fract() == 0.0 && number.abs() < 1e15 {
                format!("{}", number as i64)
            } else {
                number.to_string()
            }
        }
        _ => "-".to_string(),
    }
}

fn js_to_fixed_1(value: Option<f64>) -> String {
    let Some(number) = value else {
        return "-".to_string();
    };
    let scaled = if number >= 0.0 {
        (number * 10.0 + 0.5).floor()
    } else {
        (number * 10.0 - 0.5).ceil()
    };
    let whole = scaled as i64;
    let sign = if whole < 0 { "-" } else { "" };
    let abs = whole.abs();
    format!("{sign}{}.{}", abs / 10, abs % 10)
}

pub fn build_step4_prompt(
    company: &PromptCompany,
    hazard_source: &str,
    accident_type: &str,
    risk_level: &str,
    lec_l: Option<f64>,
    lec_e: Option<f64>,
    lec_c: Option<f64>,
    lec_d: Option<f64>,
    legal_basis: &[String],
) -> String {
    let mut prompt = STEP4_SYSTEM_PROMPT.to_string();
    prompt = replace_once(&prompt, "{industry}", &company.industry);
    prompt = replace_once(&prompt, "{scale}", &company.scale);
    prompt = replace_once(
        &prompt,
        "{processDesc}",
        text_or(&company.process_desc, "未提供"),
    );
    prompt = replace_once(&prompt, "{hazardSource}", hazard_source);
    prompt = replace_once(&prompt, "{accidentType}", accident_type);
    let level = match risk_level {
        "red" => "红色（重大风险，D>160）",
        "orange" => "橙色（较大风险，70<D≤160）",
        "yellow" => "黄色（一般风险，20<D≤70）",
        "blue" => "蓝色（低风险，D≤20）",
        other => other,
    };
    prompt = replace_once(&prompt, "{riskLevel}", level);
    prompt = replace_once(&prompt, "{lecL}", &js_number_or_dash(lec_l));
    prompt = replace_once(&prompt, "{lecE}", &js_number_or_dash(lec_e));
    prompt = replace_once(&prompt, "{lecC}", &js_number_or_dash(lec_c));
    prompt = replace_once(&prompt, "{lecD}", &js_to_fixed_1(lec_d));
    let basis = if legal_basis.is_empty() {
        "无".to_string()
    } else {
        legal_basis.join("、")
    };
    replace_once(&prompt, "{legalBasis}", &basis)
}

pub struct PromptControl<'a> {
    pub control_level: &'a str,
    pub content: &'a str,
}

pub fn build_step5_prompt(
    company: &PromptCompany,
    hazard_source: &str,
    accident_type: &str,
    risk_level: &str,
    controls: &[PromptControl<'_>],
) -> String {
    let mut prompt = STEP5_SYSTEM_PROMPT.to_string();
    prompt = replace_once(&prompt, "{industry}", &company.industry);
    prompt = replace_once(&prompt, "{scale}", &company.scale);
    prompt = replace_once(
        &prompt,
        "{processDesc}",
        text_or(&company.process_desc, "未提供"),
    );
    prompt = replace_once(&prompt, "{hazardSource}", hazard_source);
    prompt = replace_once(&prompt, "{accidentType}", accident_type);
    let level = match risk_level {
        "red" => "红色（重大风险，公司级管控）",
        "orange" => "橙色（较大风险，车间级管控）",
        "yellow" => "黄色（一般风险，班组级管控）",
        "blue" => "蓝色（低风险，岗位级管控）",
        other => other,
    };
    prompt = replace_once(&prompt, "{riskLevel}", level);
    let measures = if controls.is_empty() {
        "无".to_string()
    } else {
        controls
            .iter()
            .enumerate()
            .map(|(index, item)| {
                format!("{}. [{}] {}", index + 1, item.control_level, item.content)
            })
            .collect::<Vec<_>>()
            .join("\n")
    };
    replace_once(&prompt, "{controlMeasures}", &measures)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn extract_ts_template(source: &str) -> &str {
        let start = source.find("= `").expect("prompt template") + 3;
        let end = source[start..].find("`;").expect("prompt template end");
        &source[start..start + end]
    }

    #[test]
    fn prompts_match_typescript_templates() {
        assert_eq!(
            STEP1_SYSTEM_PROMPT,
            extract_ts_template(include_str!(
                "../../../../src/prompts/dual-prevention/step1_company.ts"
            ))
        );
        assert_eq!(
            STEP2_SYSTEM_PROMPT,
            extract_ts_template(include_str!(
                "../../../../src/prompts/dual-prevention/step2_activities.ts"
            ))
        );
        assert_eq!(
            STEP3_SYSTEM_PROMPT,
            extract_ts_template(include_str!(
                "../../../../src/prompts/dual-prevention/step3_risk_eval.ts"
            ))
        );
        assert_eq!(
            STEP4_SYSTEM_PROMPT,
            extract_ts_template(include_str!(
                "../../../../src/prompts/dual-prevention/step4_controls.ts"
            ))
        );
        assert_eq!(
            STEP5_SYSTEM_PROMPT,
            extract_ts_template(include_str!(
                "../../../../src/prompts/dual-prevention/step5_inspection.ts"
            ))
        );
    }

    #[test]
    fn step_builders_keep_empty_and_zero_rules() {
        let company = PromptCompany {
            industry: "制造".to_string(),
            scale: "小型".to_string(),
            process_desc: String::new(),
            special_equipment: Vec::new(),
            chemicals: vec!["盐酸".to_string()],
            risk_tags: Vec::new(),
        };
        let step1 = build_step1_prompt(&company);
        assert!(step1.contains("未提供"));
        assert!(step1.contains("无"));
        assert!(step1.contains("盐酸"));
        assert!(!step1.contains("{industry}"));
        let step4 = build_step4_prompt(
            &company,
            "火源",
            "火灾",
            "blue",
            Some(0.0),
            Some(2.0),
            Some(4.0),
            Some(0.0),
            &[],
        );
        assert!(step4.contains("L=-"));
        assert!(step4.contains("E=2"));
        assert!(step4.contains("D=0.0"));
        assert!(step4.contains("法规依据：无") || step4.contains("无"));
        let step5 = build_step5_prompt(&company, "火源", "火灾", "red", &[]);
        assert!(step5.contains("无"));
        assert!(step5.contains("公司级管控"));
    }
}
