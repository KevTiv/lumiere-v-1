use super::*;
use crate::tenant_privacy::{
    new_organization_flags, PrivacyOverride, PrivacyPreset, ProtectedRelease,
};

const EXPENSE: ProtectedOperation = ProtectedOperation::ExpensePostingReviewV1;

fn grant() -> RecipientGrant {
    RecipientGrant {
        scope: RecipientScope {
            organization_id: 7,
            company_id: 42,
            actor_identity: "a".repeat(64),
            role_ids: [2, 4].into(),
            issuer: "https://id.example".into(),
            audience: "https://mcp.example/mcp".into(),
            client_id: "client-1".into(),
            subject: "subject-1".into(),
            endpoint_id: "deployment-1".into(),
            placement_generation: 1,
            authorization_revision: 3,
            privacy_revision: 1,
            grant_revision: 2,
        },
        operation: EXPENSE,
        profile: RecipientProfile::MonthlyExpenseReviewV1,
        expires_at_unix: 200,
        revoked: false,
    }
}

fn configured() -> PrivacyPolicyDocument {
    PrivacyPolicyDocument {
        revision: 1,
        ..Default::default()
    }
}

fn current<'a>(
    scope: &'a RecipientScope,
    policy: &'a PrivacyPolicyDocument,
) -> RecipientContext<'a> {
    RecipientContext {
        scope,
        policy,
        now_unix: 100,
        active_human_member: true,
        proposal_enabled: true,
        may_author: true,
        endpoint: Some(VerifiedEndpoint {
            endpoint_id: "deployment-1",
            valid_until_unix: 250,
            zero_retention: false,
        }),
    }
}

#[test]
fn legacy_and_seeded_policies_never_enable_connectors_implicitly() {
    let grant = grant();
    let legacy = PrivacyPolicyDocument::from_flags(&[]).unwrap();
    let mut scope = grant.scope.clone();
    scope.privacy_revision = 0;
    let old = RecipientGrant {
        scope: scope.clone(),
        ..grant.clone()
    };
    assert_eq!(
        authorize_proposal(&old, &current(&scope, &legacy)),
        Err(RecipientDenied)
    );
    let flags = new_organization_flags(Vec::new()).unwrap();
    let seeded = PrivacyPolicyDocument::from_flags(&flags).unwrap();
    let mut ctx = current(&grant.scope, &seeded);
    ctx.endpoint.as_mut().unwrap().zero_retention = true;
    ctx.proposal_enabled = false;
    assert_eq!(authorize_proposal(&grant, &ctx), Err(RecipientDenied));
    assert_eq!(seeded.encode_flag().unwrap(), flags[0]);
}

#[test]
fn report_authority_and_layout_proposal_permission_are_independent() {
    let grant = grant();
    let mut policy = configured();
    assert!(!policy
        .for_actor(&[2, 4], &grant.scope.actor_identity)
        .allows(EXPENSE));
    assert_eq!(
        authorize_proposal(&grant, &current(&grant.scope, &policy)),
        Ok(())
    );

    policy.policy.operation_grants.insert(EXPENSE, true);
    assert!(policy
        .for_actor(&[2, 4], &grant.scope.actor_identity)
        .allows(EXPENSE));
    let mut ctx = current(&grant.scope, &policy);
    ctx.may_author = false;
    assert_eq!(authorize_proposal(&grant, &ctx), Err(RecipientDenied));
    ctx.may_author = true;
    ctx.active_human_member = false;
    assert_eq!(authorize_proposal(&grant, &ctx), Err(RecipientDenied));
}

#[test]
fn changes_to_scope_and_authority_invalidate_prior_intake() {
    let grant = grant();
    let policy = configured();
    let changes: &[fn(&mut RecipientScope)] = &[
        |s| s.organization_id += 1,
        |s| s.company_id += 1,
        |s| s.actor_identity = "b".repeat(64),
        |s| s.role_ids = [2].into(),
        |s| s.issuer.push('x'),
        |s| s.audience.push('x'),
        |s| s.client_id.push('x'),
        |s| s.subject.push('x'),
        |s| s.endpoint_id.push('x'),
        |s| s.placement_generation += 1,
        |s| s.authorization_revision += 1,
        |s| s.grant_revision += 1,
        |s| s.privacy_revision += 1,
    ];
    for change in changes {
        let mut scope = grant.scope.clone();
        change(&mut scope);
        assert_eq!(
            authorize_proposal(&grant, &current(&scope, &policy)),
            Err(RecipientDenied)
        );
    }
    let changed = PrivacyPolicyDocument {
        revision: 2,
        ..policy
    };
    assert_eq!(
        authorize_proposal(&grant, &current(&grant.scope, &changed)),
        Err(RecipientDenied)
    );
}

#[test]
fn even_matching_malformed_scopes_are_refused() {
    let policy = configured();
    let malformed: &[fn(&mut RecipientScope)] = &[
        |s| s.organization_id = 0,
        |s| s.company_id = 0,
        |s| s.actor_identity = "0".repeat(64),
        |s| s.actor_identity = "0x12".into(),
        |s| s.role_ids = [0].into(),
        |s| s.subject.clear(),
        |s| s.client_id = "*".into(),
        |s| s.audience = " ".into(),
        |s| s.issuer = "x".repeat(513),
        |s| s.placement_generation = 0,
        |s| s.authorization_revision = 0,
        |s| s.grant_revision = 0,
    ];
    for change in malformed {
        let mut invalid = grant();
        change(&mut invalid.scope);
        assert_eq!(
            authorize_proposal(&invalid, &current(&invalid.scope, &policy)),
            Err(RecipientDenied)
        );
    }
}

#[test]
fn retries_require_an_active_current_grant_for_the_exact_operation() {
    let mut grant = grant();
    let policy = configured();
    let scope = grant.scope.clone();
    let mut ctx = current(&scope, &policy);
    assert_eq!(authorize_proposal(&grant, &ctx), Ok(()));
    grant.operation = ProtectedOperation::ProductDiscountComparisonV1;
    assert_eq!(authorize_proposal(&grant, &ctx), Err(RecipientDenied));
    grant.operation = EXPENSE;
    grant.revoked = true;
    assert_eq!(authorize_proposal(&grant, &ctx), Err(RecipientDenied));
    grant.revoked = false;
    ctx.now_unix = grant.expires_at_unix;
    assert_eq!(authorize_proposal(&grant, &ctx), Err(RecipientDenied));
}

#[test]
fn endpoint_verification_and_subject_restrictions_are_current_at_every_check() {
    let grant = grant();
    let mut policy = configured();
    policy.policy.roles.insert(
        "2".into(),
        PrivacyOverride {
            provider_mode: Some(ProviderMode::ApprovedZeroRetention),
            ..Default::default()
        },
    );
    let mut ctx = current(&grant.scope, &policy);
    assert_eq!(authorize_proposal(&grant, &ctx), Err(RecipientDenied));
    ctx.endpoint.as_mut().unwrap().zero_retention = true;
    assert_eq!(authorize_proposal(&grant, &ctx), Ok(()));
    ctx.endpoint.as_mut().unwrap().valid_until_unix = ctx.now_unix;
    assert_eq!(authorize_proposal(&grant, &ctx), Err(RecipientDenied));
    ctx.endpoint.as_mut().unwrap().valid_until_unix = 250;
    ctx.endpoint.as_mut().unwrap().endpoint_id = "other";
    assert_eq!(authorize_proposal(&grant, &ctx), Err(RecipientDenied));
    ctx.endpoint = None;
    assert_eq!(authorize_proposal(&grant, &ctx), Err(RecipientDenied));

    policy.policy.users.insert(
        grant.scope.actor_identity.clone(),
        PrivacyOverride {
            provider_mode: Some(ProviderMode::PrivateOnly),
            ..Default::default()
        },
    );
    let mut ctx = current(&grant.scope, &policy);
    ctx.endpoint.as_mut().unwrap().zero_retention = true;
    assert_eq!(authorize_proposal(&grant, &ctx), Err(RecipientDenied));
    policy.policy.users.clear();
    policy.policy.roles.clear();
    policy.policy.preset = PrivacyPreset::Strict;
    assert_eq!(
        authorize_proposal(&grant, &current(&grant.scope, &policy)),
        Err(RecipientDenied)
    );
}

#[test]
fn repeated_proposals_across_clients_cannot_disclose_any_part_of_an_actor_result() {
    let mut policy = configured();
    policy.policy.operation_grants.insert(EXPENSE, true);
    assert_eq!(
        EXPENSE.descriptor().release,
        ProtectedRelease::InitiatingActor
    );
    let mut grant = grant();
    for id in ["first", "second", "first"] {
        grant.scope.client_id = id.into();
        let ctx = current(&grant.scope, &policy);
        assert_eq!(
            authorize_recipient(&grant, &ctx, RecipientRequest::ProposeLayout),
            Ok(())
        );
        // Deny even the first summary before resolving any period or population.
        for request in [
            RecipientRequest::Summary,
            RecipientRequest::SelectedRecords,
            RecipientRequest::ProtectedDocument,
        ] {
            assert_eq!(
                authorize_recipient(&grant, &ctx, request),
                Err(RecipientDenied)
            );
        }
    }
}
