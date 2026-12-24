//! 用已配置厂商的 HTTP 调用模型。连通与推理超时沿用 60 秒和 90 秒。

use std::sync::Arc;

use vault_ai::{
    call_reasoning, AppSettings, HttpTransport, RequestCancel, ReqwestTransport, SilentLog,
};
use vault_session::AppError;

use crate::model::ShellModel;
use crate::settings_desk::SharedTransport;

impl ShellModel {
    pub fn complete_configured_model(&mut self, prompt: &str) -> Result<String, AppError> {
        self.ensure_model_settings()?;
        if !self.settings.draft.api_enabled {
            return Err(AppError::message("请先在设置中启用 AI API"));
        }
        let settings = self.settings.draft.clone();
        let transport = self.settings.transport.clone();
        complete_blocking(&settings, prompt, transport)
    }

    pub(crate) fn ensure_model_settings(&mut self) -> Result<(), AppError> {
        let company_id = self.active_company().map(|company| company.id);
        if self.settings.loaded_for != company_id {
            self.reload_settings()?;
        }
        Ok(())
    }
}

pub(crate) fn complete_blocking(
    settings: &AppSettings,
    prompt: &str,
    transport: Option<Arc<dyn HttpTransport>>,
) -> Result<String, AppError> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| AppError::message(error.to_string()))?;
    let cancel = RequestCancel::new();
    runtime
        .block_on(async {
            match transport {
                Some(transport) => {
                    call_reasoning(
                        settings,
                        prompt,
                        &cancel,
                        &SharedTransport(transport),
                        &SilentLog,
                    )
                    .await
                }
                None => {
                    call_reasoning(
                        settings,
                        prompt,
                        &cancel,
                        &ReqwestTransport::new(),
                        &SilentLog,
                    )
                    .await
                }
            }
        })
        .map_err(|error| AppError::message(error.message))
}
