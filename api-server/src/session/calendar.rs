//! Calendar-only delegation. The work store holds a sealed consent record,
//! never a browser session, identity token, password or provider credential.
//! Re-resolve the current, revocable platform binding before every operation.
use super::{load_field_access_context, parse_stdb_identity_hex, workos, ApiSession};
use crate::{
    auth_password::{decrypt_token, encrypt_token},
    cold_tier::pg_pool,
    error::ApiError,
    platform_control,
    state::AppState,
    trusted_context::TrustedOperationContext,
};
use serde_json::json;

pub(crate) struct Scope<'a> {
    pub organization: u64,
    pub company: u64,
    pub actor: &'a str,
    pub connection: &'a str,
}

struct Binding {
    platform_id: String,
    workos_identity: Option<(String, String, Option<String>)>,
    token: String,
}

impl Scope<'_> {
    fn record(&self, binding: &Binding) -> String {
        json!([
            "calendar-consent-v1",
            self.organization,
            self.company,
            self.actor,
            self.connection,
            binding.platform_id,
            binding.workos_identity
        ])
        .to_string()
    }

    async fn binding(&self, state: &AppState, check_provider: bool) -> Result<Binding, ApiError> {
        let pool = pg_pool::shared_pool().ok_or(ApiError::Unauthorized)?;
        let key = state
            .config
            .stdb_credential_encryption_key
            .as_ref()
            .ok_or(ApiError::Unauthorized)?;
        let credential = platform_control::find_user_credential_by_stdb_identity(pool, self.actor)
            .await
            .map_err(ApiError::internal)?
            .ok_or(ApiError::Unauthorized)?;
        let platform_id = credential.get::<_, String>("platform_user_id");
        let profile = platform_control::find_user_profile_by_stdb_identity(pool, self.actor)
            .await
            .map_err(ApiError::internal)?
            .ok_or(ApiError::Unauthorized)?;
        if !platform_control::profile_is_active(&profile)
            || profile.get::<_, String>("platform_user_id") != platform_id
        {
            return Err(ApiError::Unauthorized);
        }
        let workos_identity = if let Some(config) = &state.config.workos_auth {
            let subject = credential
                .get::<_, Option<String>>("workos_user_id")
                .ok_or(ApiError::Unauthorized)?;
            let email = credential.get::<_, String>("email").to_lowercase();
            let admission = config
                .admissions
                .iter()
                .find(|admission| {
                    admission.user_id == subject
                        && admission.email == email
                        && admission
                            .organization_id
                            .is_none_or(|org| org == self.organization)
                })
                .ok_or(ApiError::Unauthorized)?;
            if check_provider {
                workos::check_delegated_account(state, config, admission).await?;
            }
            Some((
                config.client_id.clone(),
                subject,
                admission.workos_organization_id.clone(),
            ))
        } else {
            None
        };
        let token = decrypt_token(key, &credential.get::<_, String>("stdb_token_enc"))
            .map_err(|_| ApiError::Unauthorized)?;
        check_user_token(state, &token)?;
        Ok(Binding {
            platform_id,
            workos_identity,
            token,
        })
    }

    /// An interactive session is the only enrollment path. Consent is pinned
    /// to the exact account, tenant, company, user and configured calendar.
    pub(crate) async fn consent(
        &self,
        state: &AppState,
        context: &TrustedOperationContext,
        key: &[u8; 32],
    ) -> Result<String, ApiError> {
        if context.actor_identity() != self.actor || context.organization_id() != self.organization
        {
            return Err(ApiError::Unauthorized);
        }
        let binding = self.binding(state, false).await?;
        if binding.token != context.client().token() {
            return Err(ApiError::Unauthorized);
        }
        encrypt_token(key, &self.record(&binding))
    }

    pub(crate) async fn authorize(
        &self,
        state: &AppState,
        consent: &str,
        key: &[u8; 32],
    ) -> Result<ApiSession, ApiError> {
        let record = decrypt_token(key, consent).map_err(|_| ApiError::Unauthorized)?;
        let binding = self.binding(state, true).await?;
        if self.record(&binding) != record {
            return Err(ApiError::Unauthorized);
        }
        let client = state.client_with_token(&binding.token);
        let actual = client
            .authenticated_identity()
            .await
            .map_err(|_| ApiError::Unauthorized)?;
        if parse_stdb_identity_hex(&actual).as_deref() != Some(self.actor) {
            return Err(ApiError::Unauthorized);
        }
        let field_access = load_field_access_context(&state.stdb, self.actor, self.organization)
            .await
            .map_err(|_| ApiError::Unauthorized)?
            .ok_or(ApiError::Unauthorized)?;
        Ok(ApiSession {
            stdb_token: binding.token,
            identity_hex: self.actor.to_owned(),
            organization_id: Some(self.organization),
            field_access: Some(field_access),
        })
    }

    /// Verifies that a sealed consent token matches this exact scope and has not
    /// been invalidated by a connection key rotation/revocation.
    pub(crate) fn verify_consent_scope(
        &self,
        consent: &str,
        key: &[u8; 32],
        connection_active: bool,
    ) -> Result<(), ApiError> {
        if !connection_active {
            return Err(ApiError::Forbidden(
                "Calendar connection has been revoked".into(),
            ));
        }
        let record = decrypt_token(key, consent).map_err(|_| ApiError::Unauthorized)?;
        let parsed: serde_json::Value =
            serde_json::from_str(&record).map_err(|_| ApiError::Unauthorized)?;
        let items = parsed.as_array().ok_or(ApiError::Unauthorized)?;
        if items.len() != 7
            || items[0].as_str() != Some("calendar-consent-v1")
            || items[1].as_u64() != Some(self.organization)
            || items[2].as_u64() != Some(self.company)
            || items[3].as_str() != Some(self.actor)
            || items[4].as_str() != Some(self.connection)
        {
            return Err(ApiError::Unauthorized);
        }
        Ok(())
    }
}

fn check_user_token(state: &AppState, token: &str) -> Result<(), ApiError> {
    if token.trim().is_empty()
        || token != token.trim()
        || token == state.stdb.token()
        || state.config.stdb_finalization_token.as_deref() == Some(token)
    {
        return Err(ApiError::Unauthorized);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::test_support::test_config;

    #[test]
    fn consent_is_scope_bound_and_never_contains_an_actor_credential() {
        let binding = Binding {
            platform_id: "platform-id".into(),
            workos_identity: None,
            token: "private-token".into(),
        };
        let scope = Scope {
            organization: 1,
            company: 2,
            actor: "alice",
            connection: "calendar-a",
        };
        let grant = encrypt_token(&[3; 32], &scope.record(&binding)).unwrap();
        let record = decrypt_token(&[3; 32], &grant).unwrap();
        assert!(!record.contains(&binding.token));
        assert!(decrypt_token(&[4; 32], &grant).is_err());
        assert_ne!(
            record,
            Scope {
                organization: 2,
                ..scope
            }
            .record(&binding)
        );
        assert_ne!(
            record,
            Scope {
                company: 3,
                ..scope
            }
            .record(&binding)
        );
        assert_ne!(
            record,
            Scope {
                actor: "bob",
                ..scope
            }
            .record(&binding)
        );
        assert_ne!(
            record,
            Scope {
                connection: "b",
                ..scope
            }
            .record(&binding)
        );
        assert_ne!(
            record,
            scope.record(&Binding {
                platform_id: "another".into(),
                ..binding
            })
        );
    }

    #[test]
    fn service_and_mock_credentials_cannot_be_delegated() {
        let mut config = test_config(Some("owner"));
        config.stdb_finalization_token = Some("finalize".into());
        let state = AppState::new(config);
        for bad in ["owner", "finalize", " owner ", ""] {
            assert!(check_user_token(&state, bad).is_err());
        }
        assert!(check_user_token(&state, "user").is_ok());
    }

    #[test]
    fn revoked_or_rotated_connection_rejects_previous_consent_token() {
        let binding = Binding {
            platform_id: "platform-id".into(),
            workos_identity: None,
            token: "private-token".into(),
        };
        let key = [5u8; 32];
        let old_scope = Scope {
            organization: 1,
            company: 2,
            actor: "alice",
            connection: "old-connection-key",
        };
        let grant = encrypt_token(&key, &old_scope.record(&binding)).unwrap();
        assert!(old_scope.verify_consent_scope(&grant, &key, true).is_ok());
        // Revoked connection immediately blocks reuse of the old consent token.
        assert!(old_scope.verify_consent_scope(&grant, &key, false).is_err());
        // Reconnected fresh connection key cannot accept the revoked connection's consent.
        let reconnected_scope = Scope {
            connection: "fresh-reconnected-key",
            ..old_scope
        };
        assert!(reconnected_scope
            .verify_consent_scope(&grant, &key, true)
            .is_err());
    }
}
