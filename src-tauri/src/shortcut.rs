//! 全局快捷键字符串的解析（纯逻辑，不依赖 Tauri，便于单测）。
//!
//! 支持的写法：`Ctrl+Space`、`Ctrl+Alt+K`、`Ctrl+Shift+1`、`F 键（F1–F12）` 等，
//! 至少需要一个 Ctrl / Alt / Meta 修饰键，避免与普通输入冲突。

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Key {
    Letter(char),
    Digit(u8),
    F(u8),
    Space,
    Tab,
    Enter,
    Escape,
    Backspace,
    Delete,
    Home,
    End,
    PageUp,
    PageDown,
    ArrowUp,
    ArrowDown,
    ArrowLeft,
    ArrowRight,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShortcutSpec {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub meta: bool,
    pub key: Key,
}

pub fn parse_shortcut(value: &str) -> Option<ShortcutSpec> {
    let parts: Vec<&str> = value
        .split('+')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect();
    if parts.len() < 2 {
        return None;
    }

    let (modifier_parts, key_part) = parts.split_at(parts.len() - 1);
    let (mut ctrl, mut alt, mut shift, mut meta) = (false, false, false, false);
    for modifier in modifier_parts {
        match modifier.to_ascii_lowercase().as_str() {
            "ctrl" | "control" | "cmdorctrl" | "commandorcontrol" => ctrl = true,
            "alt" | "option" => alt = true,
            "shift" => shift = true,
            "meta" | "cmd" | "command" | "super" | "win" | "windows" => meta = true,
            _ => return None,
        }
    }
    if !ctrl && !alt && !meta {
        return None;
    }

    let key = parse_key(key_part[0])?;
    Some(ShortcutSpec {
        ctrl,
        alt,
        shift,
        meta,
        key,
    })
}

fn parse_key(raw: &str) -> Option<Key> {
    let key = raw.trim();
    if key.is_empty() {
        return None;
    }
    if key.chars().count() == 1 {
        let c = key.chars().next()?;
        if c.is_ascii_alphabetic() {
            return Some(Key::Letter(c.to_ascii_uppercase()));
        }
        if c.is_ascii_digit() {
            return Some(Key::Digit(c.to_digit(10)? as u8));
        }
        return None;
    }
    if let Some(rest) = key.strip_prefix('F').or_else(|| key.strip_prefix('f')) {
        if let Ok(num) = rest.parse::<u8>() {
            return if (1..=12).contains(&num) {
                Some(Key::F(num))
            } else {
                None
            };
        }
    }
    match key.to_ascii_lowercase().as_str() {
        "space" => Some(Key::Space),
        "tab" => Some(Key::Tab),
        "enter" | "return" => Some(Key::Enter),
        "escape" | "esc" => Some(Key::Escape),
        "backspace" => Some(Key::Backspace),
        "delete" | "del" => Some(Key::Delete),
        "home" => Some(Key::Home),
        "end" => Some(Key::End),
        "pageup" | "pgup" => Some(Key::PageUp),
        "pagedown" | "pgdn" => Some(Key::PageDown),
        "arrowup" | "up" => Some(Key::ArrowUp),
        "arrowdown" | "down" => Some(Key::ArrowDown),
        "arrowleft" | "left" => Some(Key::ArrowLeft),
        "arrowright" | "right" => Some(Key::ArrowRight),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ctrl_space() {
        let spec = parse_shortcut("Ctrl+Space").unwrap();
        assert!(spec.ctrl && !spec.alt && !spec.shift && !spec.meta);
        assert_eq!(spec.key, Key::Space);
    }

    #[test]
    fn parses_multiple_modifiers_and_letter() {
        let spec = parse_shortcut("Ctrl + Alt + k").unwrap();
        assert!(spec.ctrl && spec.alt && !spec.shift);
        assert_eq!(spec.key, Key::Letter('K'));
    }

    #[test]
    fn parses_digit_and_function_keys() {
        assert_eq!(parse_shortcut("Shift+Alt+5").unwrap().key, Key::Digit(5));
        assert_eq!(parse_shortcut("Ctrl+F12").unwrap().key, Key::F(12));
        assert!(parse_shortcut("Ctrl+F13").is_none());
        assert!(parse_shortcut("Ctrl+F0").is_none());
    }

    #[test]
    fn parses_named_keys_case_insensitively() {
        assert_eq!(parse_shortcut("ctrl+arrowup").unwrap().key, Key::ArrowUp);
        assert_eq!(parse_shortcut("Alt+PageDown").unwrap().key, Key::PageDown);
        assert_eq!(parse_shortcut("Meta+Enter").unwrap().key, Key::Enter);
    }

    #[test]
    fn rejects_invalid_input() {
        assert!(parse_shortcut("").is_none());
        assert!(parse_shortcut("Space").is_none());
        assert!(parse_shortcut("Shift+Space").is_none());
        assert!(parse_shortcut("Ctrl+Unknown").is_none());
        assert!(parse_shortcut("Hyper+Space").is_none());
        assert!(parse_shortcut("Ctrl+").is_none());
    }
}
