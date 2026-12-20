//! 工作台使用 NyxID OAuth 核验账号、空间和组织访问权限。
pub(crate) mod catalog;
mod config;
mod crypto;
mod provider;
mod routes;

use std::{
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, Zeroizing};

use crate::{
    auth::{organizations::ForwardedCredential, read_checks::ReadChecks},
    repo::{OAuthGrantRecord, Repo, RepoError},
};
pub use config::OAuthConfig;
use crypto::{digest, Vault};
pub use routes::router;

pub(crate) struct StoreAuthority(());
const STORE: StoreAuthority = StoreAuthority(());
const PROVIDER_TIMEOUT: Duration = Duration::from_secs(12);

#[derive(Debug, Clone, thiserror::Error)]
pub enum OAuthError {
    #[error("NyxID 授权不可用，请重新连接")]
    Reconnect,
    #[error("NyxID 授权服务暂时不可用")]
    Unavailable,
}

impl From<RepoError> for OAuthError {
    fn from(_: RepoError) -> Self {
        Self::Unavailable
    }
}

#[derive(Serialize, Deserialize)]
struct Tokens {
    access_token: String,
    refresh_token: String,
    expires_at: i64,
    subject_verified: bool,
    #[serde(default)]
    scope: Option<String>,
}

impl Drop for Tokens {
    fn drop(&mut self) {
        self.access_token.zeroize();
        self.refresh_token.zeroize();
    }
}

/// 同一次组织查询持有的版本；查询结束还需确认未被断开或重新授权替换。
pub(crate) struct HeldCredential {
    pub credential: ForwardedCredential,
    record: OAuthGrantRecord,
}

pub struct OAuthService {
    config: OAuthConfig,
    base_url: url::Url,
    namespace: String,
    repo: Repo,
    vault: Vault,
    http: reqwest::Client,
    refreshes: ReadChecks<(String, String), Result<(), OAuthError>>,
    browser_subject_checks: ReadChecks<(String, String), Result<(), OAuthError>>,
}

impl OAuthService {
    pub fn new(
        config: OAuthConfig,
        base_url: &str,
        issuer: &str,
        repo: Repo,
    ) -> Result<Arc<Self>, String> {
        let namespace = digest(
            &serde_json::to_string(&(
                "chrono-metaverse-oauth-v1",
                &config.origin,
                base_url.trim_end_matches('/'),
                issuer,
                &config.client_id,
            ))
            .map_err(|_| "OAuth 配置不可用")?,
        );
        let vault = Vault::new(&config.encryption_key.0).map_err(|_| "OAuth 加密配置不可用")?;
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(PROVIDER_TIMEOUT)
            .connect_timeout(Duration::from_secs(2))
            .build()
            .map_err(|_| "OAuth HTTP 客户端配置不可用")?;
        Ok(Arc::new(Self {
            config,
            base_url: url::Url::parse(base_url).map_err(|_| "OAuth 地址不可用")?,
            namespace,
            repo,
            vault,
            http,
            refreshes: ReadChecks::new(|_| false),
            browser_subject_checks: ReadChecks::new(Result::is_ok),
        }))
    }

    fn endpoint(&self, path: &str) -> url::Url {
        let mut url = self.base_url.clone();
        url.set_path(path);
        url
    }

    fn grant_id(&self, subject: &str) -> String {
        digest(&format!("{}/{}", self.namespace, subject))
    }
    fn aad(&self, record: &OAuthGrantRecord) -> String {
        format!(
            "{}/{}/{}/{}/{}",
            self.namespace, record.id, record.subject, record.incarnation, record.version
        )
    }

    fn tokens(&self, record: &OAuthGrantRecord) -> Result<Tokens, OAuthError> {
        let bytes = self.vault.open(&record.ciphertext, &self.aad(record))?;
        serde_json::from_slice(&bytes).map_err(|_| OAuthError::Unavailable)
    }

    fn sealed(
        &self,
        subject: &str,
        incarnation: &str,
        tokens: &Tokens,
    ) -> Result<OAuthGrantRecord, OAuthError> {
        let mut record = OAuthGrantRecord {
            id: self.grant_id(subject),
            subject: subject.into(),
            incarnation: incarnation.into(),
            version: crypto::random()?,
            ciphertext: String::new(),
        };
        let bytes =
            Zeroizing::new(serde_json::to_vec(tokens).map_err(|_| OAuthError::Unavailable)?);
        record.ciphertext = self.vault.seal(&bytes, &self.aad(&record))?;
        Ok(record)
    }

    pub(crate) async fn credential(
        self: &Arc<Self>,
        subject: &str,
    ) -> Result<Option<HeldCredential>, OAuthError> {
        let id = self.grant_id(subject);
        let Some(mut record) = self.repo.oauth_grant_get(&STORE, &id).await? else {
            return Ok(None);
        };
        if record.subject != subject {
            return Err(OAuthError::Unavailable);
        }
        let mut tokens = self.tokens(&record)?;
        if !tokens.subject_verified || tokens.expires_at <= seconds()? + 30 {
            let incarnation = record.incarnation.clone();
            // 只共享当前版本的刷新结果，绝不在共享任务中返回或缓存凭据。
            self.refreshes
                .check((id.clone(), record.version.clone()), false, || {
                    let service = self.clone();
                    async move {
                        // 所有调用者断开后也要完成轮换、落库并释放租约。
                        tokio::spawn(async move { service.refresh_once(record, tokens).await })
                            .await
                            .map_err(|_| OAuthError::Unavailable)?
                    }
                })
                .await?;
            record = self
                .repo
                .oauth_grant_get(&STORE, &id)
                .await?
                .ok_or(OAuthError::Reconnect)?;
            if record.subject != subject || record.incarnation != incarnation {
                return Err(OAuthError::Reconnect);
            }
            tokens = self.tokens(&record)?;
            if !tokens.subject_verified || tokens.expires_at <= seconds()? + 30 {
                return Err(OAuthError::Unavailable);
            }
        }
        Ok(Some(HeldCredential {
            credential: ForwardedCredential::retained(tokens.access_token.clone()),
            record,
        }))
    }

    async fn refresh_once(
        &self,
        record: OAuthGrantRecord,
        tokens: Tokens,
    ) -> Result<(), OAuthError> {
        let lease = crypto::random()?;
        if !self
            .repo
            .oauth_refresh_claim(&STORE, &record, &lease, seconds()?)
            .await?
        {
            // 另一副本最多依次调用 token、userinfo。等待有界，超时不抢占其租约。
            let budget = 2 * PROVIDER_TIMEOUT + Duration::from_secs(2);
            let expired =
                match tokio::time::timeout(budget, self.repo.oauth_refresh_wait(&STORE, &record))
                    .await
                {
                    Ok(Ok(expired)) => expired,
                    _ => {
                        tracing::warn!("等待其他副本刷新 NyxID 授权超时或失败，复核当前授权");
                        false
                    }
                };
            // 到期不会产生数据库事件。仅同一版本仍有效且租约已过期时才能接管。
            if !expired
                || !self
                    .repo
                    .oauth_refresh_claim(&STORE, &record, &lease, seconds()?)
                    .await?
            {
                return Ok(());
            }
        }
        let result = self.renew(&record, tokens, &lease).await;
        if result.is_err() {
            let _ = self
                .repo
                .oauth_refresh_release(&STORE, &record, &lease)
                .await;
        }
        result
    }

    async fn renew(
        &self,
        record: &OAuthGrantRecord,
        tokens: Tokens,
        lease: &str,
    ) -> Result<(), OAuthError> {
        let mut next = if tokens.expires_at <= seconds()? + 30 {
            match self.refresh(&tokens).await {
                Ok(next) => next,
                Err(OAuthError::Reconnect) => {
                    self.repo.oauth_grant_disable(&STORE, record).await?;
                    return Err(OAuthError::Reconnect);
                }
                Err(error) => return Err(error),
            }
        } else {
            tokens
        };
        let verified = match self.subject(&next.access_token).await {
            Ok(actual) if actual == record.subject => {
                next.subject_verified = true;
                Ok(())
            }
            Ok(_) | Err(OAuthError::Reconnect) => {
                self.repo.oauth_grant_disable(&STORE, record).await?;
                return Err(OAuthError::Reconnect);
            }
            Err(error) => Err(error),
        };
        // 即使 userinfo 暂时失败，也保存可能已轮换的令牌；下次使用前仍须核对主体。
        let next_record = self.sealed(&record.subject, &record.incarnation, &next)?;
        if !self
            .repo
            .oauth_refresh_finish(&STORE, record, lease, &next_record)
            .await?
        {
            return Err(OAuthError::Reconnect);
        }
        verified
    }

    pub(crate) async fn current(&self, held: &HeldCredential) -> Result<bool, OAuthError> {
        Ok(self.repo.oauth_grant_current(&STORE, &held.record).await?)
    }
}

fn seconds() -> Result<i64, OAuthError> {
    i64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| OAuthError::Unavailable)?
            .as_secs(),
    )
    .map_err(|_| OAuthError::Unavailable)
}
