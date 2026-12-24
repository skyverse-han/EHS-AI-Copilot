use crate::model::{WorkType, WorkTypeCategory};

pub struct StandardWorkType {
    pub id: &'static str,
    pub name: &'static str,
    pub risk_level: i64,
    pub description: &'static str,
}

/// 八类标准危险作业。标识、名称、风险等级和说明与种子数据一致。
pub const STANDARD_WORK_TYPES: [StandardWorkType; 8] = [
    StandardWorkType {
        id: "wt-hot-work",
        name: "动火作业",
        risk_level: 4,
        description: "在禁火区进行焊接、切割等可能产生火焰、火花或高温的作业",
    },
    StandardWorkType {
        id: "wt-confined-space",
        name: "受限空间作业",
        risk_level: 5,
        description: "进入塔、罐、槽、管道、地下室等受限空间进行的作业",
    },
    StandardWorkType {
        id: "wt-blind-plate",
        name: "盲板抽堵作业",
        risk_level: 3,
        description: "在设备管道上抽堵盲板的作业",
    },
    StandardWorkType {
        id: "wt-height-work",
        name: "高处作业",
        risk_level: 4,
        description: "在坠落高度基准面2米及以上有可能坠落的高处进行的作业",
    },
    StandardWorkType {
        id: "wt-lifting",
        name: "吊装作业",
        risk_level: 4,
        description: "利用各种吊装机具将设备、工件、器具等吊起的作业",
    },
    StandardWorkType {
        id: "wt-temp-power",
        name: "临时用电作业",
        risk_level: 3,
        description: "在正式运行的电源上接拆临时电源的作业",
    },
    StandardWorkType {
        id: "wt-excavation",
        name: "动土作业",
        risk_level: 3,
        description: "在厂区地面进行挖掘、打桩等作业",
    },
    StandardWorkType {
        id: "wt-road-closure",
        name: "断路作业",
        risk_level: 2,
        description: "在厂区交通道路上进行施工影响正常交通的作业",
    },
];

pub fn standard_work_type(id: &str) -> Option<&'static StandardWorkType> {
    STANDARD_WORK_TYPES.iter().find(|item| item.id == id)
}

#[allow(dead_code)]
pub fn seeded_work_type(spec: &StandardWorkType, now: i64) -> WorkType {
    WorkType {
        id: spec.id.to_string(),
        name: spec.name.to_string(),
        category: WorkTypeCategory::Standard,
        description: Some(spec.description.to_string()),
        risk_level: spec.risk_level,
        created_at: now,
        updated_at: now,
    }
}
