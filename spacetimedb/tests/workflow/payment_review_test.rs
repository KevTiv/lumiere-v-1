//! Published payment route, immutable evidence and stale task protection.
use super::human_tasks_test::{seed_member, seed_role};
use super::recovery_test::{decision, seed_published_gate};
use crate::accounting::payment_management::{
    create_payment_account, create_payment_transaction, payment_account, payment_transaction,
    post_payment_transaction, CreatePaymentAccountParams, CreatePaymentTransactionParams,
};
use crate::accounting_tests::helpers::seed_bank_journal;
use crate::core::business_changes::business_change;
use crate::core::organization::company;
use crate::documents::documents::{
    add_document_version, create_document, document, AddDocumentVersionParams, CreateDocumentParams,
};
use crate::test_harness::OrgFixture;
use crate::types::{PartnerType, PaymentDirection, PaymentProviderCode, PaymentTransactionStatus};
use crate::workflow::{
    decide_workflow_human_task_for_actor, workflow_human_task, GuardedActionKey,
    WorkflowHumanTaskStatus, WorkflowTaskAssignment,
};
use spacetimedb::ReducerContext;

pub(super) fn joint_payment_review(ctx: &ReducerContext) -> Result<(), String> {
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org = fixture.organization_id;
    let company_id = fixture.company_id;
    let currency_id = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("company")?
        .currency_id;
    let (journal, _) = seed_bank_journal(ctx, &fixture)?;
    create_payment_account(
        ctx,
        org,
        CreatePaymentAccountParams {
            company_id,
            provider_code: PaymentProviderCode::Mtn,
            name: "Review wallet".into(),
            provider_label: None,
            reference_raw: None,
            currency_id,
            account_journal_id: journal,
            fee_account_id: None,
            clearing_account_id: None,
            is_primary: false,
            metadata: None,
        },
    )?;
    let account = ctx
        .db
        .payment_account()
        .payment_account_by_org()
        .filter(&org)
        .find(|a| a.name == "Review wallet")
        .ok_or("account")?;
    create_document(
        ctx,
        org,
        Some(company_id),
        CreateDocumentParams {
            name: "Receipt".into(),
            file_name: "receipt.txt".into(),
            file_size: 10,
            description: None,
            mimetype: "text/plain".into(),
            checksum: "a".repeat(64),
            url: format!("/api/documents/blobs/object/{org}/eu/{}", "a".repeat(32)),
            folder_id: None,
            res_model: None,
            res_id: None,
            partner_id: None,
            tag_ids: vec![],
            is_favorite: false,
            classification_id: None,
            retention_days: None,
            fiscal_kind: None,
            residency_region: None,
            metadata: None,
        },
    )?;
    let file = ctx
        .db
        .document()
        .document_by_org()
        .filter(&org)
        .find(|d| d.name == "Receipt")
        .ok_or("document")?;
    let mut params = CreatePaymentTransactionParams {
        company_id,
        payment_account_id: account.id,
        direction: PaymentDirection::Inbound,
        partner_type: PartnerType::Customer,
        partner_id: fixture.partner_id,
        external_reference: Some("PAY-REVIEW".into()),
        gross_external_amount: 100.0,
        settlement_amount: 100.0,
        net_account_amount: 100.0,
        currency_id,
        occurred_at: Some(ctx.timestamp),
        source_entity: None,
        source_entity_id: None,
        evidence_document_ids: vec![file.id, file.id],
        metadata: None,
    };
    if create_payment_transaction(ctx, org, params.clone()).is_ok() {
        return Err("duplicate payment file accepted".into());
    }
    params.evidence_document_ids.pop();
    create_payment_transaction(ctx, org, params)?;
    let payment = ctx
        .db
        .payment_transaction()
        .payment_transaction_by_org()
        .filter(&org)
        .find(|p| p.external_reference.as_deref() == Some("PAY-REVIEW"))
        .ok_or("payment")?;
    if post_payment_transaction(ctx, org, payment.id).is_ok() {
        return Err("payment bypassed mandatory review".into());
    }
    let role = seed_role(
        ctx,
        org,
        vec![
            "workflow_task:approve",
            "payment_transaction:read",
            "payment_transaction:post",
            "document:read",
            "document_version:read",
        ],
    );
    let reviewer = seed_member(ctx, &fixture, role, None);
    seed_published_gate(
        ctx,
        &fixture,
        role,
        GuardedActionKey::PostPaymentTransaction,
        WorkflowTaskAssignment::AnyCandidate,
    )?;
    post_payment_transaction(ctx, org, payment.id)?;
    post_payment_transaction(ctx, org, payment.id)?;
    let tasks = || {
        ctx.db
            .workflow_human_task()
            .human_task_by_org()
            .filter(&org)
            .filter(|t| t.subject_id == payment.id && t.subject_model == "payment_transaction")
            .collect::<Vec<_>>()
    };
    let submitted = tasks();
    let [first] = submitted.as_slice() else {
        return Err("duplicate review task".into());
    };
    let evidence: Vec<_> = ctx
        .db
        .business_change()
        .business_change_by_record()
        .filter((&org, &"workflow_human_task".to_string(), &first.id))
        .filter(|e| e.operation == "submit_payment_evidence")
        .collect();
    if evidence.len() != 1
        || !evidence[0].changes_json.contains(&"a".repeat(64))
        || evidence[0].changes_json.contains("/api/documents")
    {
        return Err("payment submission lost private pins or included a URL".into());
    }
    add_document_version(
        ctx,
        org,
        file.id,
        AddDocumentVersionParams {
            file_name: "receipt.txt".into(),
            file_size: 11,
            mimetype: "text/plain".into(),
            checksum: "b".repeat(64),
            url: format!("/api/documents/blobs/object/{org}/eu/{}", "b".repeat(32)),
            changes_description: Some("Correction".into()),
            restore_from_version_id: None,
            restore_base_version_id: None,
        },
    )?;
    let failed = decide_workflow_human_task_for_actor(
        ctx,
        org,
        reviewer,
        decision(ctx, first, "stale-files")?,
    )
    .err()
    .ok_or("stale payment posted")?;
    if !failed.contains("subject")
        || ctx
            .db
            .payment_transaction()
            .id()
            .find(&payment.id)
            .is_none_or(|p| {
                p.status != PaymentTransactionStatus::Draft || p.account_payment_id.is_some()
            })
    {
        return Err(format!("stale payment decision was not atomic: {failed}"));
    }
    post_payment_transaction(ctx, org, payment.id)?;
    let second = tasks()
        .into_iter()
        .find(|t| t.id != first.id && t.subject_revision_hash != first.subject_revision_hash)
        .ok_or("new revision did not get independent review")?;
    let result = decide_workflow_human_task_for_actor(
        ctx,
        org,
        reviewer,
        decision(ctx, &second, "fresh-files")?,
    )?;
    let posted = ctx
        .db
        .payment_transaction()
        .id()
        .find(&payment.id)
        .ok_or("posted payment")?;
    if result.status != WorkflowHumanTaskStatus::Approved
        || posted.status != PaymentTransactionStatus::Posted
        || posted.account_payment_id.is_none()
    {
        return Err("joint approval did not post the exact payment".into());
    }
    Ok(())
}
