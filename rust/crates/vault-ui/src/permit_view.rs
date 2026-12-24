//! 危险作业许可三栏。文案是简体中文。状态变更只走生命周期，不提供旧审批桥。

use std::path::Path;

use egui::{RichText, ScrollArea, TextEdit};

use crate::model::{CompactPane, ShellModel};
use crate::permit_desk::{
    action_label, available_actions, standard_type_names, status_label, PermitPane,
};
use crate::theme::Palette;
use vault_permits::{WorkPermitAction, PERSONNEL_HEADERS};

enum Act {
    None,
    Pane(PermitPane),
    Create,
    Select(String),
    AddPerson,
    SelectPerson(String),
    AddCertificate,
    Transition(WorkPermitAction),
    ExportExcel,
    ImportExcel,
    ImportZones,
    SaveZone,
    ImportEquipment,
    CreateCustomType,
    ExportEquipment,
    SyncEquipment,
    QueryWeather,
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
        Act::SaveZone => model.save_manual_zone(),
        Act::ImportEquipment => {
            let path = Path::new(model.permits.equipment_path.trim()).to_path_buf();
            model.import_equipment_file(&path).map(|_| ())
        }
        Act::CreateCustomType => model.create_custom_work_type().map(|_| ()),
        Act::ExportEquipment => {
            let path = if model.permits.equipment_export_path.trim().is_empty() {
                std::env::temp_dir().join("equipment.csv")
            } else {
                Path::new(model.permits.equipment_export_path.trim()).to_path_buf()
            };
            model.export_equipment_file(&path)
        }
        Act::SyncEquipment => model.sync_equipment_from_config().map(|_| ()),
        Act::QueryWeather => model.query_permit_weather().map(|_| ()),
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
    ui.label(RichText::new("八类标准作业").color(palette.text_secondary));
    for name in standard_type_names() {
        paint(model, name);
        ui.label(RichText::new(name).color(palette.text_primary));
    }
    ui.separator();
    for (pane, label) in [
        (PermitPane::Permits, "作业申请"),
        (PermitPane::Personnel, "人员与证书"),
        (PermitPane::Zones, "工厂区域"),
        (PermitPane::Equipment, "设备台账"),
        (PermitPane::Weather, "天气影响"),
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
                    format!("{} · {}", permit.work_type_name, status_label(permit.status)),
                )
            })
            .collect();
        if rows.is_empty() {
            ui.label(RichText::new("还没有作业申请。").color(palette.text_muted));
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
        RichText::new("状态变更只走生命周期，不提供旧审批桥。")
            .color(palette.text_muted)
            .size(12.0),
    );
    let types = model.permits.work_types.clone();
    let selected_name = types
        .iter()
        .find(|item| item.id == model.permits.work_type_id)
        .map(|item| item.name.clone())
        .unwrap_or_else(|| "选择作业类型".into());
    ui.label(RichText::new("作业类型").color(palette.text_secondary));
    egui::ComboBox::from_id_salt("permit-work-type")
        .selected_text(selected_name)
        .show_ui(ui, |ui| {
            for item in &types {
                ui.selectable_value(
                    &mut model.permits.work_type_id,
                    item.id.clone(),
                    item.name.as_str(),
                );
            }
        });
    field(ui, palette, "作业地点", &mut model.permits.work_location, "车间或装置");
    field(
        ui,
        palette,
        "计划开始",
        &mut model.permits.work_start,
        "毫秒时间戳或 2030-06-14 08:00",
    );
    field(
        ui,
        palette,
        "计划结束",
        &mut model.permits.work_end,
        "毫秒时间戳或 2030-06-15 18:00",
    );
    field(ui, palette, "作业内容", &mut model.permits.work_content, "作业内容");
    field(ui, palette, "申请人", &mut model.permits.applicant_name, "申请人");
    field(
        ui,
        palette,
        "自定义作业名称",
        &mut model.permits.custom_type_name,
        "例如：设备检修",
    );
    if ui.button("新增自定义类型").clicked() {
        *action = Act::CreateCustomType;
    }
    if ui.button("创建作业申请").clicked() {
        *action = Act::Create;
    }
    ui.separator();
    if let Some(permit) = model.permits.current.clone() {
        heading(
            ui,
            model,
            palette,
            &format!("{} · {}", permit.permit_number, status_label(permit.status)),
        );
        ui.label(format!(
            "{} · {} · 修订 {}",
            permit.work_type_name, permit.work_location, permit.revision
        ));
        ui.label(&permit.work_content);
        field(ui, palette, "操作人", &mut model.permits.actor, "操作人");
        field(ui, palette, "说明", &mut model.permits.note, "说明");
        ui.horizontal_wrapped(|ui| {
            for item in available_actions(permit.status) {
                if ui.button(action_label(*item)).clicked() {
                    *action = Act::Transition(*item);
                }
            }
        });
        paint(model, "时间窗外不能开工");
        ui.label(
            RichText::new("开工和复工必须落在计划作业期间内，时间窗外不能开工。")
                .color(palette.text_muted)
                .size(12.0),
        );
        let headers = PERSONNEL_HEADERS.join("、");
        paint(model, &format!("人员 Excel 固定表头：{headers}"));
        ui.label(
            RichText::new(format!("人员 Excel 固定表头：{headers}")).color(palette.text_muted),
        );
        paint(model, "请使用 .dxf 或 .json");
        ui.label(
            RichText::new("工厂区域请使用 .dxf 或 .json。")
                .color(palette.text_muted)
                .size(12.0),
        );
    } else {
        ui.label(
            RichText::new("从左侧选择一个作业申请查看详情，或创建新的作业申请。")
                .color(palette.text_muted),
        );
    }
}

fn personnel(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "人员与资质");
    let headers = PERSONNEL_HEADERS.join("、");
    paint(model, &format!("人员 Excel 固定表头：{headers}"));
    ui.label(RichText::new(format!("人员 Excel 固定表头：{headers}")).color(palette.text_secondary));
    field(ui, palette, "姓名", &mut model.permits.person_name, "姓名");
    field(ui, palette, "工号", &mut model.permits.person_employee_id, "工号");
    field(ui, palette, "电话", &mut model.permits.person_phone, "电话");
    ui.label(RichText::new("角色").color(palette.text_secondary));
    egui::ComboBox::from_id_salt("permit-role")
        .selected_text(model.permits.person_role.clone())
        .show_ui(ui, |ui| {
            for role in ["负责人", "监护人", "作业人员"] {
                ui.selectable_value(&mut model.permits.person_role, role.to_string(), role);
            }
        });
    if ui.button("添加人员").clicked() {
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
                ui.label(format!(
                    "证书 {} {}",
                    certificate.certificate_type,
                    certificate.certificate_number.unwrap_or_default()
                ));
            }
        }
    }
    ui.separator();
    field(ui, palette, "证书类型", &mut model.permits.cert_type, "须与作业类型名称一致");
    field(ui, palette, "证书编号", &mut model.permits.cert_number, "证书编号");
    field(ui, palette, "发证日期", &mut model.permits.cert_issue, "毫秒或日期");
    field(ui, palette, "到期日期", &mut model.permits.cert_expiry, "毫秒或日期");
    field(ui, palette, "发证机关", &mut model.permits.cert_authority, "发证机关");
    if ui.button("添加证书").clicked() {
        *action = Act::AddCertificate;
    }
    field(ui, palette, "Excel 路径", &mut model.permits.excel_path, "xlsx 文件");
    ui.horizontal(|ui| {
        if ui.button("导出人员 Excel").clicked() {
            *action = Act::ExportExcel;
        }
        if ui.button("导入人员 Excel").clicked() {
            *action = Act::ImportExcel;
        }
    });
}

fn zones(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "工厂区域");
    paint(model, "请使用 .dxf 或 .json");
    ui.label(
        RichText::new("导入工厂区域请使用 .dxf 或 .json。不支持 DWG。")
            .color(palette.text_muted),
    );
    field(ui, palette, "区域文件", &mut model.permits.zone_path, ".dxf 或 .json");
    if ui.button("导入 DXF/JSON").clicked() {
        *action = Act::ImportZones;
    }
    field(ui, palette, "区域名称", &mut model.permits.zone_name, "手填区域");
    if ui.button("保存区域").clicked() {
        *action = Act::SaveZone;
    }
    for zone in &model.permits.zones {
        ui.label(format!(
            "{} · {}",
            zone.zone_name,
            zone.zone_type.clone().unwrap_or_default()
        ));
    }
}

fn equipment(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "设备台账");
    field(
        ui,
        palette,
        "设备文件",
        &mut model.permits.equipment_path,
        "JSON / CSV / XLSX",
    );
    if ui.button("导入设备").clicked() {
        *action = Act::ImportEquipment;
    }
    field(
        ui,
        palette,
        "导出路径",
        &mut model.permits.equipment_export_path,
        "equipment.csv",
    );
    if ui.button("导出设备 CSV").clicked() {
        *action = Act::ExportEquipment;
    }
    ui.separator();
    heading(ui, model, palette, "外部系统同步");
    ui.horizontal(|ui| {
        for (value, label) in [("file", "文件"), ("api", "接口"), ("database", "数据库")] {
            if ui
                .selectable_label(model.permits.sync_kind == value, label)
                .clicked()
            {
                model.permits.sync_kind = value.into();
            }
        }
    });
    field(ui, palette, "文件路径", &mut model.permits.sync_file_path, "JSON / CSV / XLSX");
    field(ui, palette, "接口地址", &mut model.permits.sync_endpoint, "https://example.invalid/equipment");
    field(ui, palette, "接口密钥", &mut model.permits.sync_api_key, "可选");
    field(ui, palette, "连接字符串", &mut model.permits.sync_connection, "数据库连接");
    if ui.button("同步外部系统").clicked() {
        *action = Act::SyncEquipment;
    }
    for asset in &model.permits.equipment {
        ui.label(format!(
            "{} · {}",
            asset.equipment_name,
            asset.equipment_code.clone().unwrap_or_default()
        ));
    }
}

fn weather(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "天气影响");
    paint(model, "未配置 OpenWeatherMap API Key");
    ui.label(
        RichText::new("没有天气密钥时，查询会提示：未配置 OpenWeatherMap API Key。")
            .color(palette.text_muted),
    );
    field(ui, palette, "地点", &mut model.permits.weather_location, "作业地点");
    field(
        ui,
        palette,
        "天气密钥",
        &mut model.permits.weather_key,
        "OpenWeatherMap API Key",
    );
    if ui.button("查询天气").clicked() {
        *action = Act::QueryWeather;
    }
    if !model.permits.weather_line.is_empty() {
        let line = model.permits.weather_line.clone();
        paint(model, &line);
        ui.label(line);
    }
}

fn detail(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, action: &mut Act) {
    heading(ui, model, palette, "许可详情");
    if let Some(permit) = &model.permits.current {
        ui.label(format!("编号 {}", permit.permit_number));
        ui.label(format!("状态 {}", status_label(permit.status)));
        ui.label(format!("地点 {}", permit.work_location));
        ui.label(format!("申请人 {}", permit.applicant_name));
        ui.label(format!("人员 {} 人", permit.personnel.len()));
    } else {
        ui.label(RichText::new("尚未选择作业申请。").color(palette.text_muted));
    }
    ui.separator();
    weather(ui, model, palette, action);
}

fn heading(ui: &mut egui::Ui, model: &mut ShellModel, palette: Palette, text: &str) {
    paint(model, text);
    ui.heading(RichText::new(text).color(palette.text_heading));
}

fn paint(model: &mut ShellModel, line: &str) {
    model.permits.painted.push(line.to_string());
}

fn field(ui: &mut egui::Ui, palette: Palette, label: &str, text: &mut String, hint: &str) {
    ui.label(RichText::new(label).color(palette.text_secondary));
    ui.add(
        TextEdit::singleline(text)
            .hint_text(hint)
            .desired_width(f32::INFINITY),
    );
}
