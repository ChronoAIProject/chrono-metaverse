//! chrono-app-template 公开配置与调用者身份。只允许显式声明的字段离开服务端。

use axum::{extract::State, http::header, response::IntoResponse, Json};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::{auth::Caller, config::ConfigError, config_policy, AppState};

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
enum Layout {
    Workspace,
    Gallery,
    Focus,
    Corporate,
    Observatory,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
enum Theme {
    Nyx,
    Cma,
    Chronoai,
    Holo,
    Matrix,
    Light,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppConfig {
    #[schema(min_length = 1, max_length = 80)]
    name: String,
    permission_namespace: String,
    #[schema(inline)]
    layout: Layout,
    #[schema(inline)]
    theme: Theme,
    // 与模板一致，最终值由运行环境决定，接口响应始终包含这个字段。
    #[serde(default)]
    #[schema(required = true)]
    assistant: bool,
}

impl AppConfig {
    pub fn load(path: Option<&str>, assistant: Option<&str>) -> Result<Self, ConfigError> {
        let source = match path {
            Some(path) => std::fs::read_to_string(path)
                .map_err(|e| ConfigError::Invalid("APP_CONFIG_PATH", e.to_string()))?,
            None => include_str!("../../../../app.config.json").to_owned(),
        };
        Self::parse(&source, assistant)
    }

    fn parse(source: &str, assistant: Option<&str>) -> Result<Self, ConfigError> {
        let mut config: Self = serde_json::from_str(source).map_err(|e| {
            ConfigError::Invalid(
                "APP_CONFIG_PATH",
                format!("配置格式错误，第 {} 行", e.line()),
            )
        })?;
        let name = config.name.trim();
        // 权限词表固定为 metaverse:*，不能通过换肤改变已有角色的授权范围。
        if !config_policy::valid_app(
            name.chars().count(),
            config.name.chars().any(char::is_control),
            config.permission_namespace == "metaverse",
        ) {
            return Err(ConfigError::Invalid(
                "APP_CONFIG_PATH",
                "应用名或权限命名空间无效".into(),
            ));
        }
        config.name = name.to_owned();
        let enabled = assistant.map(str::parse).transpose().map_err(|_| {
            ConfigError::Invalid("NYX_ASSISTANT_ENABLED", "必须为 true 或 false".into())
        })?;
        config.assistant = config_policy::assistant(enabled);
        Ok(config)
    }
}

#[utoipa::path(get, path = "/api/app", operation_id = "get_app_config", tag = "public",
    responses((status = 200, description = "站点公开配置", body = AppConfig)))]
pub async fn app_config(State(state): State<AppState>) -> impl IntoResponse {
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(state.app_config),
    )
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    subject: String,
    service_id: String,
}

#[utoipa::path(get, path = "/api/v1/me", operation_id = "get_my_identity", tag = "identity",
    security(("nyxid_identity" = [])),
    responses((status = 200, description = "已验证的代理身份", body = Identity),
              (status = 401, description = "缺少身份、验签失败或令牌重放"),
              (status = 503, description = "身份服务或数据库不可用")))]
pub async fn me(caller: Caller) -> impl IntoResponse {
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(Identity {
            subject: caller.subject,
            service_id: caller.service_id,
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn public_settings_are_bounded_and_fail_closed() {
        let mut config = json!({"name":"  空间  ", "permissionNamespace":"metaverse", "theme":"cma", "layout":"gallery"});
        let settings = AppConfig::parse(&config.to_string(), Some("false")).unwrap();
        assert_eq!(settings.name, "空间");
        assert!(!settings.assistant);
        assert!(AppConfig::parse(&config.to_string(), Some("1")).is_err());
        for (key, value) in [
            ("name", " "),
            ("name", "空间\n"),
            ("name", &"中".repeat(81)),
            ("permissionNamespace", "other"),
            ("layout", "none"),
            ("theme", "none"),
            ("token", "private"),
        ] {
            let mut bad = config.clone();
            bad[key] = json!(value);
            assert!(AppConfig::parse(&bad.to_string(), None).is_err());
        }
        config["name"] = json!("中".repeat(80));
        assert!(
            AppConfig::parse(&config.to_string(), None)
                .unwrap()
                .assistant
        );
    }
}
