//! 深浅色数值来自 `src/renderer/index.css`。默认深色，只持久化 `isDarkMode`。

use egui::{Color32, CornerRadius, Stroke, Visuals};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ThemeFile {
    #[serde(rename = "isDarkMode")]
    pub is_dark_mode: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct Palette {
    pub bg_darkest: Color32,
    pub bg_dark: Color32,
    pub bg_card: Color32,
    pub bg_hover: Color32,
    pub text_primary: Color32,
    pub text_secondary: Color32,
    pub text_muted: Color32,
    pub text_heading: Color32,
    pub accent: Color32,
    pub danger: Color32,
    pub success: Color32,
    pub warning: Color32,
    pub info: Color32,
    pub border: Color32,
}

impl Palette {
    pub fn dark() -> Self {
        Self {
            bg_darkest: hex(0x14, 0x14, 0x13),
            bg_dark: hex(0x1a, 0x1a, 0x18),
            bg_card: hex(0x28, 0x28, 0x26),
            bg_hover: hex(0x30, 0x30, 0x30),
            text_primary: hex(0xe8, 0xe6, 0xdc),
            text_secondary: hex(0xb0, 0xae, 0xa5),
            text_muted: hex(0x8a, 0x88, 0x80),
            text_heading: hex(0xfa, 0xf9, 0xf5),
            accent: hex(0xd9, 0x77, 0x57),
            danger: hex(0xc7, 0x5c, 0x3f),
            success: hex(0x78, 0x8c, 0x5d),
            warning: hex(0xd9, 0xa0, 0x57),
            info: hex(0x6a, 0x9b, 0xcc),
            border: hex(0x38, 0x38, 0x36),
        }
    }

    pub fn light() -> Self {
        Self {
            bg_darkest: hex(0xfa, 0xf9, 0xf5),
            bg_dark: hex(0xf5, 0xf4, 0xef),
            bg_card: hex(0xff, 0xff, 0xff),
            bg_hover: hex(0xee, 0xed, 0xea),
            text_primary: hex(0x14, 0x14, 0x13),
            text_secondary: hex(0x66, 0x64, 0x60),
            text_muted: hex(0x76, 0x72, 0x66),
            text_heading: hex(0x14, 0x14, 0x13),
            accent: hex(0xa8, 0x50, 0x30),
            danger: hex(0x9e, 0x3a, 0x28),
            success: hex(0x4a, 0x6e, 0x2e),
            warning: hex(0x8f, 0x6a, 0x1e),
            info: hex(0x3d, 0x65, 0x85),
            border: hex(0xe8, 0xe6, 0xdc),
        }
    }

    pub fn visuals(self) -> Visuals {
        let mut visuals = if self.bg_darkest.r() < 40 {
            Visuals::dark()
        } else {
            Visuals::light()
        };
        visuals.window_fill = self.bg_card;
        visuals.panel_fill = self.bg_dark;
        visuals.extreme_bg_color = self.bg_darkest;
        visuals.faint_bg_color = self.bg_hover;
        visuals.code_bg_color = self.bg_darkest;
        visuals.window_stroke = Stroke::new(1.0_f32, self.border);
        visuals.widgets.noninteractive.bg_fill = self.bg_card;
        visuals.widgets.noninteractive.fg_stroke = Stroke::new(1.0_f32, self.text_secondary);
        visuals.widgets.inactive.bg_fill = self.bg_darkest;
        visuals.widgets.inactive.fg_stroke = Stroke::new(1.0_f32, self.text_primary);
        visuals.widgets.inactive.bg_stroke = Stroke::new(1.0_f32, self.border);
        visuals.widgets.hovered.bg_fill = self.bg_hover;
        visuals.widgets.hovered.fg_stroke = Stroke::new(1.0_f32, self.text_heading);
        visuals.widgets.hovered.bg_stroke = Stroke::new(1.0_f32, self.accent);
        visuals.widgets.active.bg_fill = self.accent;
        visuals.widgets.active.fg_stroke = Stroke::new(1.0_f32, Color32::WHITE);
        visuals.selection.bg_fill = self.accent.linear_multiply(0.35);
        visuals.selection.stroke = Stroke::new(1.0_f32, self.accent);
        visuals.window_corner_radius = CornerRadius::same(16);
        visuals.menu_corner_radius = CornerRadius::same(12);
        visuals
    }
}

const fn hex(r: u8, g: u8, b: u8) -> Color32 {
    Color32::from_rgb(r, g, b)
}
