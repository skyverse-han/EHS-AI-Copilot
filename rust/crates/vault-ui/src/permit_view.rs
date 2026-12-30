//! 危险作业许可三栏。文案是简体中文。状态变更只走生命周期，不提供旧审批桥。

use std::path::Path;

use egui::{RichText, ScrollArea, TextEdit};

use crate::model::{CompactPane, ShellModel};
use crate::permit_desk::{
    action_label, available_actions, equipment_status_label, standard_type_names, status_label,
    PermitPane,
};
use crate::theme::Palette;
use vault_permits::{EquipmentStatus, WorkPermitAction, WorkPermitStatus, PERSONNEL_HEADERS};

enum Act {
    None,
    Pane(PermitPane),
    Create,
    UpdatePermit,
    Select(String),
    AddPerson,
    SelectPerson(String),
    AddCertificate,
    Transition(WorkPermitAction),
    ExportExcel,
    ImportExcel,
    ImportZones,
    ImportAnnotation,
    SaveZone,
    SelectZone(String),
    UpdateZone,
    DeleteZone,
    ExportZones,
    ImportEquipment,
    CreateEquipment,
    SelectEquipment(String),
    UpdateEquipment,
    DeleteEquipment,
    CreateCustomType,
    ExportEquipment(&'static str),
    SyncEquipment,
    QueryWeather,
    TriggerAi,
    SelectReport(String),
}

pub fn show(ctx: &egui::Context, model: &mut ShellModel, palette: Palette, compact: bool) {
    model.permits.painted.clear();
    let mut action = Act::None;
    if compact {
        egui::CentralPanel::default().show(ctx, |ui| match model.compact_pane {
            CompactPane::Navigation => navigation(ui, model, palette, &mut action),
            CompactPane::Work => work(ui, model, palette, &mut action),
            CompactPane::Detail => detail(ui, model, palette, &mut action),
        });
    } else {
        if !model.left_collapsed {
            egui::SidePanel::left("permit-nav")
                .resizable(true)
                .default_width(260.0)
                .width_range(200.0..=400.0)
                .show(ctx, |ui| navigation(ui, model, palette, &mut action));
        }
        if !model.right_collapsed {
            egui::SidePanel::right("permit-detail")
                .resizable(true)
                .default_width(340.0)
                .width_range(240.0..=500.0)
                .show(ctx, |ui| detail(ui, model, palette, &mut action));
        }
        egui::CentralPanel::default().show(ctx, |ui| work(ui, model, palette, &mut action));
    }
    apply(model, action);
}

fn apply(model: &mut ShellModel, action: Act) {
    let result = match action {
        Act::None => return,
        Act::Pane(pane) => {
            model.set_permit_pane(pane);
            return;
        }
        Act::Create => model.create_permit_from_form().map(|_| ()),
        Act::UpdatePermit => model.update_permit_from_form(),
        Act::Select(id) => model.select_permit(&id),
        Act::AddPerson => model.add_permit_person().map(|_| ()),
        Act::SelectPerson(id) => {
            model.permits.selected_person = id;
            return;
        }
        Act::AddCertificate => model.add_permit_certificate(),
        Act::Transition(action) => model.transition_permit(action).map(|_| ()),
        Act::ExportExcel => {
            let path = excel_path(model);
            model.export_personnel_excel(&path).map(|_| ())
        }
        Act::ImportExcel => {
            let path = Path::new(model.permits.excel_path.trim()).to_path_buf();
            model.import_personnel_excel_file(&path)
        }
        Act::ImportZones => {
            let path = Path::new(model.permits.zone_path.trim()).to_path_buf();
            model.import_factory_file(&path).map(|_| ())
        }
        Act::ImportAnnotation => {
            let path = Path::new(model.permits.annotation_path.trim()).to_path_buf();
            model.import_image_annotation_file(&path).map(|_| ())
        }
        Act::SaveZone => model.save_manual_zone(),
        Act::SelectZone(id) => model.select_zone(&id),
        Act::UpdateZone => model.update_selected_zone(),
        Act::DeleteZone => model.delete_selected_zone(),
        Act::ExportZones => {
            let path = if model.permits.zone_export_path.trim().is_empty() {
                std::env::temp_dir().join("factory-map.json")
            } else {
                Path::new(model.permits.zone_export_path.trim()).to_path_buf()
            };
            model.export_factory_map_file(&path)
        }
        Act::ImportEquipment => {
            let path = Path::new(model.permits.equipment_path.trim()).to_path_buf();
            model.import_equipment_file(&path).map(|_| ())
        }
        Act::CreateEquipment => model.create_equipment_from_form().map(|_| ()),
        Act::SelectEquipment(id) => model.select_equipment(&id),
        Act::UpdateEquipment => model.update_selected_equipment(),
        Act::DeleteEquipment => model.delete_selected_equipment(),
        Act::CreateCustomType => model.create_custom_work_type().map(|_| ()),
        Act::ExportEquipment(ext) => {
            let path = if model.permits.equipment_export_path.trim().is_empty() {
                std::env::temp_dir().join(format!("equipment.{ext}"))
            } else {
                let typed = Path::new(model.permits.equipment_export_path.trim()).to_path_buf();
                if typed.extension().is_some() {
                    typed
                } else {
                    typed.with_extension(ext)
                }
            };
            model.export_equipment_file(&path)
        }
        Act::SyncEquipment => model.sync_equipment_from_config().map(|_| ()),
        Act::QueryWeather => model.query_permit_weather().map(|_| ()),
        Act::TriggerAi => model.trigger_permit_ai_analysis(),
        Act::SelectReport(id) => model.select_ai_report(&id),
    };
    if let Err(error) = result {
        model.permits.error = Some(error.message);
    }
}

fn excel_path(model: &ShellModel) -> std::path::PathBuf {
    let typed = model.permits.excel_path.trim();
    if !typed.is_empty() {
        return Path::new(typed).to_path_buf();
    }
    std::env::temp_dir().join("personnel.xlsx")
}

fn navigation(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "危险作业许可");
    paint(model, "八类标准作业");
    ui.label(RichText::new(crate::i18n::tr(model.locale, "八类标准作业")).color(palette.text_secondary));
    for name in standard_type_names() {
        paint(model, name);
        ui.label(RichText::new(crate::i18n::tr(model.locale, name)).color(palette.text_primary));
    }
    ui.separator();
    for (pane, label) in [
        (PermitPane::Permits, crate::i18n::tr(model.locale, "作业申请")),
        (PermitPane::Personnel, crate::i18n::tr(model.locale, "人员与证书")),
        (PermitPane::Zones, crate::i18n::tr(model.locale, "工厂区域")),
        (PermitPane::Equipment, crate::i18n::tr(model.locale, "设备台账")),
        (PermitPane::Weather, crate::i18n::tr(model.locale, "天气影响")),
        (PermitPane::Ai, crate::i18n::tr(model.locale, "AI 分析报告")),
    ] {
        if ui
            .selectable_label(model.permits.pane == pane, label)
            .clicked()
        {
            *action = Act::Pane(pane);
        }
    }
    ui.separator();
    heading(ui, model, palette, "申请列表");
    ScrollArea::vertical().show(ui, |ui| {
        let rows: Vec<(String, String, String)> = model
            .permits
            .permits
            .iter()
            .map(|permit| {
                (
                    permit.id.clone(),
                    permit.permit_number.clone(),
                    format!("{} · {}", permit.work_type_name, crate::i18n::tr(model.locale, status_label(permit.status))),
                )
            })
            .collect();
        if rows.is_empty() {
            ui.label(RichText::new(crate::i18n::tr(model.locale, "还没有作业申请。")).color(palette.text_muted));
        }
        for (id, number, line) in rows {
            let selected = model.permits.selected_id == id;
            if ui.selectable_label(selected, format!("{number}  {line}")).clicked() {
                *action = Act::Select(id);
            }
        }
    });
}

fn work(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    match model.permits.pane {
        PermitPane::Permits => permit_form(ui, model, palette, action),
        PermitPane::Personnel => personnel(ui, model, palette, action),
        PermitPane::Zones => zones(ui, model, palette, action),
        PermitPane::Equipment => equipment(ui, model, palette, action),
        PermitPane::Weather => weather(ui, model, palette, action),
        PermitPane::Ai => ai_reports(ui, model, palette, action),
    }
    if let Some(error) = model.permit_error().map(str::to_string) {
        paint(model, &error);
        ui.label(RichText::new(error).color(palette.danger));
    }
    if let Some(notice) = model.permit_notice().map(str::to_string) {
        paint(model, &notice);
        ui.label(RichText::new(notice).color(palette.success));
    }
}

fn permit_form(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "危险作业许可管理");
    paint(model, "状态变更只走生命周期，不提供旧审批桥");
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "状态变更只走生命周期，不提供旧审批桥。"))
            .color(palette.text_muted)
            .size(12.0),
    );
    let types = model.permits.work_types.clone();
    let selected_name = types
        .iter()
        .find(|item| item.id == model.permits.work_type_id)
        .map(|item| crate::i18n::tr(model.locale, &item.name))
        .unwrap_or_else(|| crate::i18n::tr(model.locale, "选择作业类型"));
    ui.label(RichText::new(crate::i18n::tr(model.locale, "作业类型")).color(palette.text_secondary));
    egui::ComboBox::from_id_salt("permit-work-type")
        .selected_text(selected_name)
        .show_ui(ui, |ui| {
            for item in &types {
                ui.selectable_value(
                    &mut model.permits.work_type_id,
                    item.id.clone(),
                    crate::i18n::tr(model.locale, &item.name),
                );
            }
        });
    field(ui, model.locale, palette, "作业地点", &mut model.permits.work_location, "车间或装置");
    field(
        ui,
        model.locale,
        palette,
        "计划开始",
        &mut model.permits.work_start,
        "毫秒时间戳或 2030-06-14 08:00",
    );
    field(
        ui,
        model.locale,
        palette,
        "计划结束",
        &mut model.permits.work_end,
        "毫秒时间戳或 2030-06-15 18:00",
    );
    field(ui, model.locale, palette, "作业内容", &mut model.permits.work_content, "作业内容");
    field(ui, model.locale, palette, "申请人", &mut model.permits.applicant_name, "申请人");
    field(
        ui,
        model.locale,
        palette,
        "自定义作业名称",
        &mut model.permits.custom_type_name,
        "例如：设备检修",
    );
    if ui.button(crate::i18n::tr(model.locale, "新增自定义类型")).clicked() {
        *action = Act::CreateCustomType;
    }
    if ui.button(crate::i18n::tr(model.locale, "创建作业申请")).clicked() {
        *action = Act::Create;
    }
    if let Some(permit) = model.permits.current.clone() {
        if permit.status == WorkPermitStatus::Draft || permit.status == WorkPermitStatus::Rejected {
            paint(model, "草稿或驳回后可改地点和内容");
            ui.label(
                RichText::new(crate::i18n::tr(model.locale, "草稿或驳回后可改地点和内容"))
                    .color(palette.text_muted)
                    .size(12.0),
            );
            if ui.button(crate::i18n::tr(model.locale, "保存地点和内容")).clicked() {
                *action = Act::UpdatePermit;
            }
        }
    }
    ui.separator();
    if let Some(permit) = model.permits.current.clone() {
        heading(
            ui,
            model,
            palette,
            &format!("{} · {}", permit.permit_number, crate::i18n::tr(model.locale, status_label(permit.status))),
        );
        let revision_line = model.trf(
            "{} · {} · 修订 {}",
            &[
                crate::i18n::tr(model.locale, &permit.work_type_name),
                permit.work_location.clone(),
                permit.revision.to_string(),
            ],
        );
        paint(model, &revision_line);
        ui.label(revision_line);
        ui.label(&permit.work_content);
        field(ui, model.locale, palette, "操作人", &mut model.permits.actor, "操作人");
        field(ui, model.locale, palette, "说明", &mut model.permits.note, "说明");
        ui.horizontal_wrapped(|ui| {
            for item in available_actions(permit.status) {
                if ui.button(crate::i18n::tr(model.locale, action_label(*item))).clicked() {
                    *action = Act::Transition(*item);
                }
            }
        });
        paint(model, "时间窗外不能开工");
        ui.label(
            RichText::new(crate::i18n::tr(model.locale, "开工和复工必须落在计划作业期间内，时间窗外不能开工。"))
                .color(palette.text_muted)
                .size(12.0),
        );
        let headers = PERSONNEL_HEADERS.join("、");
        paint(model, &format!("人员 Excel 固定表头：{headers}"));
        ui.label(
            RichText::new(
                model
                    .tr("人员 Excel 固定表头：{headers}")
                    .replace("{headers}", &headers),
            )
            .color(palette.text_muted),
        );
        paint(model, "请使用 .dxf 或 .json");
        ui.label(
            RichText::new(crate::i18n::tr(model.locale, "工厂区域请使用 .dxf 或 .json。"))
                .color(palette.text_muted)
                .size(12.0),
        );
    } else {
        ui.label(
            RichText::new(crate::i18n::tr(model.locale, "从左侧选择一个作业申请查看详情，或创建新的作业申请。"))
                .color(palette.text_muted),
        );
    }
}

fn personnel(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "人员与资质");
    let headers = PERSONNEL_HEADERS.join("、");
    paint(model, &format!("人员 Excel 固定表头：{headers}"));
    ui.label(
        RichText::new(
            model
                .tr("人员 Excel 固定表头：{headers}")
                .replace("{headers}", &headers),
        )
        .color(palette.text_secondary),
    );
    field(ui, model.locale, palette, "姓名", &mut model.permits.person_name, "姓名");
    field(ui, model.locale, palette, "工号", &mut model.permits.person_employee_id, "工号");
    field(ui, model.locale, palette, "电话", &mut model.permits.person_phone, "电话");
    ui.label(RichText::new(crate::i18n::tr(model.locale, "角色")).color(palette.text_secondary));
    egui::ComboBox::from_id_salt("permit-role")
        .selected_text(model.permits.person_role.clone())
        .show_ui(ui, |ui| {
            for role in [crate::i18n::tr(model.locale, "负责人"), crate::i18n::tr(model.locale, "监护人"), crate::i18n::tr(model.locale, "作业人员")] {
                ui.selectable_value(&mut model.permits.person_role, role.to_string(), role);
            }
        });
    if ui.button(crate::i18n::tr(model.locale, "添加人员")).clicked() {
        *action = Act::AddPerson;
    }
    if let Some(permit) = model.permits.current.clone() {
        for person in permit.personnel {
            let selected = model.permits.selected_person == person.id;
            if ui
                .selectable_label(
                    selected,
                    format!("{} · {}", person.name, person.role.as_str()),
                )
                .clicked()
            {
                *action = Act::SelectPerson(person.id.clone());
            }
            for certificate in person.certificates {
                ui.label(model.trf(
                    "证书 {} {}",
                    &[
                        certificate.certificate_type.clone(),
                        certificate.certificate_number.clone().unwrap_or_default(),
                    ],
                ));
            }
        }
    }
    ui.separator();
    field(ui, model.locale, palette, "证书类型", &mut model.permits.cert_type, "须与作业类型名称一致");
    field(ui, model.locale, palette, "证书编号", &mut model.permits.cert_number, "证书编号");
    field(ui, model.locale, palette, "发证日期", &mut model.permits.cert_issue, "毫秒或日期");
    field(ui, model.locale, palette, "到期日期", &mut model.permits.cert_expiry, "毫秒或日期");
    field(ui, model.locale, palette, "发证机关", &mut model.permits.cert_authority, "发证机关");
    if ui.button(crate::i18n::tr(model.locale, "添加证书")).clicked() {
        *action = Act::AddCertificate;
    }
    field(ui, model.locale, palette, "Excel 路径", &mut model.permits.excel_path, "xlsx 文件");
    ui.horizontal(|ui| {
        if ui.button(crate::i18n::tr(model.locale, "导出人员 Excel")).clicked() {
            *action = Act::ExportExcel;
        }
        if ui.button(crate::i18n::tr(model.locale, "导入人员 Excel")).clicked() {
            *action = Act::ImportExcel;
        }
    });
}

fn zones(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "工厂区域");
    paint(model, "请使用 .dxf 或 .json");
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "导入工厂区域请使用 .dxf 或 .json。不支持 DWG。"))
            .color(palette.text_muted),
    );
    field(ui, model.locale, palette, "区域文件", &mut model.permits.zone_path, ".dxf 或 .json");
    if ui.button(crate::i18n::tr(model.locale, "导入 DXF/JSON")).clicked() {
        *action = Act::ImportZones;
    }
    field(
        ui,
        model.locale,
        palette,
        "图片标注文件",
        &mut model.permits.annotation_path,
        "图片标注 JSON",
    );
    paint(model, "导入图片标注 JSON");
    if ui.button(crate::i18n::tr(model.locale, "导入图片标注 JSON")).clicked() {
        *action = Act::ImportAnnotation;
    }
    field(ui, model.locale, palette, "区域名称", &mut model.permits.zone_name, "手填区域");
    field(ui, model.locale, palette, "区域类型", &mut model.permits.zone_type, "储罐区");
    field(ui, model.locale, palette, "风险等级", &mut model.permits.zone_risk, "1");
    field(ui, model.locale, palette, "区域说明", &mut model.permits.zone_description, "区域说明");
    ui.horizontal_wrapped(|ui| {
        if ui.button(crate::i18n::tr(model.locale, "保存区域")).clicked() {
            *action = Act::SaveZone;
        }
        paint(model, "更新区域");
        if ui.button(crate::i18n::tr(model.locale, "更新区域")).clicked() {
            *action = Act::UpdateZone;
        }
        paint(model, "删除区域");
        if ui.button(crate::i18n::tr(model.locale, "删除区域")).clicked() {
            *action = Act::DeleteZone;
        }
        paint(model, "导出工厂区域");
        if ui.button(crate::i18n::tr(model.locale, "导出工厂区域")).clicked() {
            *action = Act::ExportZones;
        }
    });
    field(
        ui,
        model.locale,
        palette,
        "区域导出路径",
        &mut model.permits.zone_export_path,
        "factory-map.json",
    );
    let zones = model.permits.zones.clone();
    for zone in zones {
        let selected = model.permits.selected_zone_id == zone.id;
        if ui
            .selectable_label(
                selected,
                format!(
                    "{} · {}",
                    zone.zone_name,
                    zone.zone_type.clone().unwrap_or_default()
                ),
            )
            .clicked()
        {
            *action = Act::SelectZone(zone.id);
        }
    }
}

fn equipment(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "设备台账");
    field(
        ui,
        model.locale,
        palette,
        "设备文件",
        &mut model.permits.equipment_path,
        "JSON / CSV / XLSX",
    );
    if ui.button(crate::i18n::tr(model.locale, "导入设备")).clicked() {
        *action = Act::ImportEquipment;
    }
    field(ui, model.locale, palette, "设备名称", &mut model.permits.equipment_name, "设备名称");
    field(ui, model.locale, palette, "设备编号", &mut model.permits.equipment_code, "设备编号");
    field(ui, model.locale, palette, "设备类型", &mut model.permits.equipment_type, "设备类型");
    ui.label(RichText::new(crate::i18n::tr(model.locale, "设备状态")).color(palette.text_secondary));
    egui::ComboBox::from_id_salt("permit-equipment-status")
        .selected_text(crate::i18n::tr(model.locale, &model.permits.equipment_status))
        .show_ui(ui, |ui| {
            for status in [
                EquipmentStatus::Normal,
                EquipmentStatus::Maintenance,
                EquipmentStatus::OutOfService,
            ] {
                let label = equipment_status_label(status);
                ui.selectable_value(
                    &mut model.permits.equipment_status,
                    label.to_string(),
                    crate::i18n::tr(model.locale, label),
                );
            }
        });
    field(
        ui,
        model.locale,
        palette,
        "设备说明",
        &mut model.permits.equipment_description,
        "设备说明",
    );
    ui.horizontal_wrapped(|ui| {
        paint(model, "添加设备");
        if ui.button(crate::i18n::tr(model.locale, "添加设备")).clicked() {
            *action = Act::CreateEquipment;
        }
        paint(model, "更新设备");
        if ui.button(crate::i18n::tr(model.locale, "更新设备")).clicked() {
            *action = Act::UpdateEquipment;
        }
        paint(model, "删除设备");
        if ui.button(crate::i18n::tr(model.locale, "删除设备")).clicked() {
            *action = Act::DeleteEquipment;
        }
    });
    field(
        ui,
        model.locale,
        palette,
        "导出路径",
        &mut model.permits.equipment_export_path,
        "equipment.json / equipment.csv / equipment.xlsx",
    );
    ui.horizontal_wrapped(|ui| {
        paint(model, "导出设备 JSON");
        if ui.button(crate::i18n::tr(model.locale, "导出设备 JSON")).clicked() {
            *action = Act::ExportEquipment("json");
        }
        if ui.button(crate::i18n::tr(model.locale, "导出设备 CSV")).clicked() {
            *action = Act::ExportEquipment("csv");
        }
        paint(model, "导出设备 XLSX");
        if ui.button(crate::i18n::tr(model.locale, "导出设备 XLSX")).clicked() {
            *action = Act::ExportEquipment("xlsx");
        }
    });
    ui.separator();
    heading(ui, model, palette, "外部系统同步");
    ui.horizontal(|ui| {
        for (value, label) in [("file", crate::i18n::tr(model.locale, "文件")), ("api", crate::i18n::tr(model.locale, "接口")), ("database", crate::i18n::tr(model.locale, "数据库"))] {
            if ui
                .selectable_label(model.permits.sync_kind == value, label)
                .clicked()
            {
                model.permits.sync_kind = value.into();
            }
        }
    });
    field(ui, model.locale, palette, "文件路径", &mut model.permits.sync_file_path, "JSON / CSV / XLSX");
    field(ui, model.locale, palette, "接口地址", &mut model.permits.sync_endpoint, "https://example.invalid/equipment");
    field(ui, model.locale, palette, "接口密钥", &mut model.permits.sync_api_key, "可选");
    field(ui, model.locale, palette, "连接字符串", &mut model.permits.sync_connection, "数据库连接");
    if ui.button(crate::i18n::tr(model.locale, "同步外部系统")).clicked() {
        *action = Act::SyncEquipment;
    }
    let equipment = model.permits.equipment.clone();
    for asset in equipment {
        let selected = model.permits.selected_equipment_id == asset.id;
        if ui
            .selectable_label(
                selected,
                format!(
                    "{} · {} · {}",
                    asset.equipment_name,
                    asset.equipment_code.clone().unwrap_or_default(),
                    crate::i18n::tr(model.locale, equipment_status_label(asset.status))
                ),
            )
            .clicked()
        {
            *action = Act::SelectEquipment(asset.id);
        }
    }
}

fn weather(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "天气影响");
    paint(model, "未配置 OpenWeatherMap API Key");
    ui.label(
        RichText::new(crate::i18n::tr(model.locale, "没有天气密钥时，查询会提示：未配置 OpenWeatherMap API Key。"))
            .color(palette.text_muted),
    );
    field(ui, model.locale, palette, "地点", &mut model.permits.weather_location, "作业地点");
    field(
        ui,
        model.locale,
        palette,
        "天气密钥",
        &mut model.permits.weather_key,
        "OpenWeatherMap API Key",
    );
    if ui.button(crate::i18n::tr(model.locale, "查询天气")).clicked() {
        *action = Act::QueryWeather;
    }
    if !model.permits.weather_line.is_empty() {
        let line = model.permits.weather_line.clone();
        paint(model, &line);
        ui.label(line);
    }
}

fn ai_reports(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "AI 分析报告");
    paint(model, "危险作业 AI 分析功能尚未实现");
    ui.label(
        RichText::new(crate::i18n::tr(
            model.locale,
            "危险作业 AI 分析功能尚未实现",
        ))
        .color(palette.text_muted),
    );
    if ui.button(crate::i18n::tr(model.locale, "触发 AI 分析")).clicked() {
        *action = Act::TriggerAi;
    }
    if !model.permits.ai_line.is_empty() {
        let line = model.permits.ai_line.clone();
        paint(model, &line);
        ui.label(RichText::new(&line).color(palette.danger));
    }
    ui.separator();
    heading(ui, model, palette, "历史分析");
    let reports = if model.permits.selected_id.is_empty() {
        model.permits.ai_reports.clone()
    } else {
        model.permits.permit_ai_reports.clone()
    };
    if reports.is_empty() {
        ui.label(
            RichText::new(crate::i18n::tr(model.locale, "还没有分析报告。"))
                .color(palette.text_muted),
        );
    }
    for report in reports {
        let selected = model.permits.selected_report_id == report.id;
        let line = format!(
            "{} · {} · {}",
            report.risk_level,
            report.overall_risk_score,
            report.report_content
        );
        paint(model, &line);
        if ui.selectable_label(selected, line).clicked() {
            *action = Act::SelectReport(report.id);
        }
    }
    if let Some(report) = model.permits.current_report.clone() {
        ui.separator();
        heading(ui, model, palette, "报告正文");
        paint(model, "综合风险分");
        ui.label(model.trf(
            "综合风险分 {}",
            &[report.overall_risk_score.to_string()],
        ));
        ui.label(model.trf("风险等级 {}", &[report.risk_level.clone()]));
        paint(model, &report.report_content);
        ui.label(&report.report_content);
        paint_analysis(ui, model, palette, "天气分析", report.weather_analysis.as_ref());
        paint_analysis(
            ui,
            model,
            palette,
            "交叉作业",
            report.cross_work_analysis.as_ref(),
        );
        paint_analysis(
            ui,
            model,
            palette,
            "人员分析",
            report.personnel_analysis.as_ref(),
        );
        paint_analysis(
            ui,
            model,
            palette,
            "设备分析",
            report.equipment_analysis.as_ref(),
        );
        for item in report.recommendations {
            ui.label(item);
        }
    }
}

fn paint_analysis(
    ui: &mut egui::Ui,
    model: &mut ShellModel,
    palette: Palette,
    title: &str,
    value: Option<&serde_json::Value>,
) {
    heading(ui, model, palette, title);
    if let Some(value) = value {
        let text = value.to_string();
        paint(model, &text);
        ui.label(text);
    }
}

fn detail(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "许可详情");
    if let Some(permit) = &model.permits.current {
        ui.label(model.trf("编号 {}", &[permit.permit_number.clone()]));
        ui.label(format!(
            "{} {}",
            crate::i18n::tr(model.locale, "状态"),
            crate::i18n::tr(model.locale, status_label(permit.status))
        ));
        ui.label(model.trf("地点 {}", &[permit.work_location.clone()]));
        ui.label(model.trf("申请人 {}", &[permit.applicant_name.clone()]));
        ui.label(model.trf("人员 {} 人", &[permit.personnel.len().to_string()]));
    } else {
        ui.label(RichText::new(crate::i18n::tr(model.locale, "尚未选择作业申请。")).color(palette.text_muted));
    }
    ui.separator();
    ai_reports(ui, model, palette, action);
    ui.separator();
    weather(ui, model, palette, action);
}

fn heading(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, text: impl AsRef<str>) {
    let text = text.as_ref();
    paint(model, text);
    ui.heading(RichText::new(model.tr(text)).color(palette.text_heading));
}

fn paint(model: &mut ShellModel, line: impl AsRef<str>) {
    model.permits.painted.push(line.as_ref().to_string());
}

fn field(ui: &mut egui::Ui, locale: crate::i18n::Locale, palette: Palette, label: impl AsRef<str>, text: &mut String, hint: impl AsRef<str>) {
    ui.label(RichText::new(crate::i18n::tr(locale, label.as_ref())).color(palette.text_secondary));
    ui.add(
        TextEdit::singleline(text)
            .hint_text(crate::i18n::tr(locale, hint.as_ref()))
            .desired_width(f32::INFINITY),
    );
}
