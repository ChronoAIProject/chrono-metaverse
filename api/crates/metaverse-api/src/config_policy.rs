//! 应用配置决策。独立验证时以本文件作为 Verus 入口。
#![cfg_attr(verus_keep_ghost, feature(proc_macro_hygiene))]
#[cfg(verus_keep_ghost)]
use vstd::prelude::*;

#[cfg_attr(verus_keep_ghost, verus_spec(ok =>
    ensures ok <==> length >= 1 && length <= 80 && !control && namespace_matches,
))]
pub fn valid_app(length: usize, control: bool, namespace_matches: bool) -> bool {
    (1..=80).contains(&length) && !control && namespace_matches
}

#[cfg_attr(verus_keep_ghost, verus_spec(enabled =>
    ensures enabled <==> configured != Some(false),
))]
pub fn assistant(configured: Option<bool>) -> bool {
    configured.unwrap_or(true)
}
