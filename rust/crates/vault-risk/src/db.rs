use std::cell::{Cell, RefCell};
use std::path::PathBuf;

use crate::types::*;

#[derive(Clone, Debug)]
pub struct Data {
    pub companies: Vec<Company>,
    pub profiles: Vec<RiskCompanyProfile>,
    pub activities: Vec<Activity>,
    pub risks: Vec<RiskItem>,
    pub controls: Vec<ControlMeasure>,
    pub inspections: Vec<InspectionItem>,
    pub articles: Vec<Article>,
    pub executions: Vec<InspectionExecution>,
    pub orders: Vec<RemediationOrder>,
    pub requests: Vec<RemediationRequest>,
    pub adoptions: Vec<RiskAdoption>,
    pub followups: Vec<FollowupAdoption>,
    pub next_activity_id: i64,
    pub next_risk_id: i64,
    pub next_control_id: i64,
    pub next_inspection_id: i64,
}

impl Default for Data {
    fn default() -> Self {
        Self {
            companies: Vec::new(),
            profiles: Vec::new(),
            activities: Vec::new(),
            risks: Vec::new(),
            controls: Vec::new(),
            inspections: Vec::new(),
            articles: Vec::new(),
            executions: Vec::new(),
            orders: Vec::new(),
            requests: Vec::new(),
            adoptions: Vec::new(),
            followups: Vec::new(),
            next_activity_id: 1,
            next_risk_id: 1,
            next_control_id: 1,
            next_inspection_id: 1,
        }
    }
}

impl Data {
    pub fn company(&self, id: &str) -> Option<&Company> {
        self.companies.iter().find(|company| company.id == id)
    }

    pub fn company_mut(&mut self, id: &str) -> Option<&mut Company> {
        self.companies.iter_mut().find(|company| company.id == id)
    }

    pub fn insert_company(&mut self, company: Company) {
        if let Some(existing) = self.company_mut(&company.id) {
            *existing = company;
        } else {
            self.companies.push(company);
        }
    }

    pub fn alloc_activity_id(&mut self) -> i64 {
        let id = self.next_activity_id;
        self.next_activity_id += 1;
        id
    }

    pub fn alloc_risk_id(&mut self) -> i64 {
        let id = self.next_risk_id;
        self.next_risk_id += 1;
        id
    }

    pub fn alloc_control_id(&mut self) -> i64 {
        let id = self.next_control_id;
        self.next_control_id += 1;
        id
    }

    pub fn alloc_inspection_id(&mut self) -> i64 {
        let id = self.next_inspection_id;
        self.next_inspection_id += 1;
        id
    }

    pub fn note_activity_id(&mut self, id: i64) {
        self.next_activity_id = self.next_activity_id.max(id + 1);
    }

    pub fn note_risk_id(&mut self, id: i64) {
        self.next_risk_id = self.next_risk_id.max(id + 1);
    }

    pub fn note_control_id(&mut self, id: i64) {
        self.next_control_id = self.next_control_id.max(id + 1);
    }

    pub fn note_inspection_id(&mut self, id: i64) {
        self.next_inspection_id = self.next_inspection_id.max(id + 1);
    }

    pub fn activity(&self, id: i64) -> Option<&Activity> {
        self.activities.iter().find(|activity| activity.id == id)
    }

    pub fn activity_mut(&mut self, id: i64) -> Option<&mut Activity> {
        self.activities
            .iter_mut()
            .find(|activity| activity.id == id)
    }

    pub fn risk(&self, id: i64) -> Option<&RiskItem> {
        self.risks.iter().find(|risk| risk.id == id)
    }

    pub fn article(&self, id: &str) -> Option<&Article> {
        self.articles.iter().find(|article| article.id == id)
    }

    pub fn article_mut(&mut self, id: &str) -> Option<&mut Article> {
        self.articles.iter_mut().find(|article| article.id == id)
    }
}

pub struct RiskDb {
    data: RefCell<Data>,
    pub evidence_root: PathBuf,
    pub fail_next_event: Cell<bool>,
    pub fail_next_adoption: Cell<bool>,
}

impl RiskDb {
    pub fn new(evidence_root: impl Into<PathBuf>) -> Self {
        Self {
            data: RefCell::new(Data::default()),
            evidence_root: evidence_root.into(),
            fail_next_event: Cell::new(false),
            fail_next_adoption: Cell::new(false),
        }
    }

    pub fn with<T>(&self, f: impl FnOnce(&Data) -> T) -> T {
        f(&self.data.borrow())
    }

    pub fn with_mut<T>(&self, f: impl FnOnce(&mut Data) -> T) -> T {
        f(&mut self.data.borrow_mut())
    }

    pub fn transaction<T>(
        &self,
        f: impl FnOnce(&mut Data) -> Result<T, crate::error::AppError>,
    ) -> Result<T, crate::error::AppError> {
        let backup = self.data.borrow().clone();
        let outcome = {
            let mut data = self.data.borrow_mut();
            f(&mut data)
        };
        match outcome {
            Ok(value) => Ok(value),
            Err(err) => {
                *self.data.borrow_mut() = backup;
                Err(err)
            }
        }
    }
}
