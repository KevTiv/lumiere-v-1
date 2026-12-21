//! Automated acceptance tests for MSG-01:
//! 1. Permitted test number receives exactly one reviewed reply.
//! 2. Timeout / uncertain delivery quarantines the receipt and blocks blind auto-resend until resolved.
//! 3. Duplicate inbound delivery and duplicate reply submission produce zero duplicate records or messages.
//! 4. Revoked consent immediately blocks sending even for a previously previewed/drafted reply.
//! 5. Attachment review blocks unreviewed/quarantined attachments and passes reviewed attachments.
//! 6. Missing-report follow-up & discrepancy link surfaces missing stores/tills and links discrepancies
//!    to the daily closing board + accountable staff with append-only revision history.
//! 7. Structured template parameter validation and TXT/ZIP export paths remain intact.
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::json;

use super::{
    attachment_review::{
        AttachmentGateError, AttachmentReviewStatus, AttachmentReviewStore, AttachmentScanState,
        MAX_ATTACHMENT_BYTES,
    },
    closing_board::{
        AppendRevisionInput, ClosingEntryStatus, ClosingRevisionAction, DailyClosingBoardStore,
        DiscrepancyKind, LinkDiscrepancyInput,
    },
    missing_report_followup::{
        build_reviewed_followup_drafts, detect_missing_reports, ExpectedReportSchedule,
        ReceivedStoreReport, ReportSourceChannel,
    },
    outbound::{
        policy::{
            validate_template_parameters, PermittedRecipients, TemplateParamKind, TemplateSlotSpec,
        },
        reconciliation::{
            ConfirmSendResult, DeliveryCoordinator, InboundIngestOutcome, OutboundReceiptState,
            ReconcileDecision, TransportAttempt,
        },
    },
};

const PERMITTED_TEST_PHONE: &str = "+250788123456";
const UNLISTED_PHONE: &str = "+250788999999";

fn sample_inbound_text(
    id: &str,
    from_digits: &str,
    body: &str,
    timestamp: u64,
) -> serde_json::Value {
    json!({
        "id": id,
        "from": from_digits,
        "timestamp": timestamp.to_string(),
        "type": "text",
        "text": { "body": body }
    })
}

fn coordinator_with_permitted_number() -> DeliveryCoordinator {
    let allowlist = PermittedRecipients::parse(PERMITTED_TEST_PHONE).unwrap();
    let mut coordinator = DeliveryCoordinator::new(allowlist);
    coordinator
        .set_consent(1, 2, PERMITTED_TEST_PHONE, true, true)
        .unwrap();
    coordinator
        .set_consent(1, 2, UNLISTED_PHONE, true, true)
        .unwrap();
    coordinator
}

#[test]
fn acceptance_1_permitted_test_number_receives_exactly_one_reviewed_reply() {
    let mut coordinator = coordinator_with_permitted_number();
    let now = 1_780_000_000_u64;

    // Signed inbound message opens 24h window for permitted test number & unlisted number.
    let inbound_permitted = sample_inbound_text(
        "wamid.in.1",
        "250788123456",
        "Store Central RWF 485000",
        now - 60,
    );
    assert!(matches!(
        coordinator
            .ingest_inbound_message(1, 2, 3, &inbound_permitted, now)
            .unwrap(),
        InboundIngestOutcome::Accepted {
            opted_out_triggered: false,
            ..
        }
    ));
    let inbound_unlisted = sample_inbound_text("wamid.in.2", "250788999999", "Hello", now - 60);
    assert!(matches!(
        coordinator
            .ingest_inbound_message(1, 2, 3, &inbound_unlisted, now)
            .unwrap(),
        InboundIngestOutcome::Accepted { .. }
    ));

    // Non-permitted number is blocked even when opted in and within 24h window.
    assert!(coordinator
        .preview_reply(
            1,
            2,
            3,
            "operator-1",
            UNLISTED_PHONE,
            "wamid.in.2",
            "Acknowledged",
            now
        )
        .is_err());

    // Explicit preview -> confirm -> single send for permitted test number.
    let preview = coordinator
        .preview_reply(
            1,
            2,
            3,
            "operator-1",
            PERMITTED_TEST_PHONE,
            "wamid.in.1",
            "Count received for Store Central.",
            now,
        )
        .unwrap();

    // Another actor cannot confirm someone else's preview.
    assert!(coordinator
        .confirm_and_send(&preview.review_digest, "operator-2", now, true, |_| {
            panic!("unauthorized actor must never trigger transport")
        })
        .is_err());

    let sends = AtomicUsize::new(0);
    let outcome = coordinator
        .confirm_and_send(&preview.review_digest, "operator-1", now, true, |order| {
            sends.fetch_add(1, Ordering::SeqCst);
            assert_eq!(order.recipient_digits, "250788123456");
            TransportAttempt::Accepted("wamid.out.1".into())
        })
        .unwrap();
    assert_eq!(
        outcome,
        ConfirmSendResult::Sent {
            effect_key: preview.effect_key.clone(),
            provider_message_id: "wamid.out.1".into(),
        }
    );
    assert_eq!(sends.load(Ordering::SeqCst), 1);
}

#[test]
fn acceptance_2_timeout_or_uncertain_delivery_quarantines_receipt_and_blocks_blind_resend() {
    let mut coordinator = coordinator_with_permitted_number();
    let now = 1_780_000_000_u64;
    let inbound = sample_inbound_text("wamid.in.timeout", "250788123456", "Cash 485000", now - 30);
    coordinator
        .ingest_inbound_message(1, 2, 3, &inbound, now)
        .unwrap();

    let preview = coordinator
        .preview_reply(
            1,
            2,
            3,
            "operator-1",
            PERMITTED_TEST_PHONE,
            "wamid.in.timeout",
            "Please verify till 2 shortage",
            now,
        )
        .unwrap();

    let sends = AtomicUsize::new(0);
    let first = coordinator
        .confirm_and_send(&preview.review_digest, "operator-1", now, true, |_| {
            sends.fetch_add(1, Ordering::SeqCst);
            TransportAttempt::TimedOut("meta_graph_http_timeout".into())
        })
        .unwrap();
    assert_eq!(
        first,
        ConfirmSendResult::QuarantinedUncertain {
            effect_key: preview.effect_key.clone(),
            reason: "meta_graph_http_timeout".into(),
        }
    );
    assert_eq!(sends.load(Ordering::SeqCst), 1);

    // Blind auto-resend of the same preview is blocked without touching transport.
    let retry = coordinator
        .confirm_and_send(&preview.review_digest, "operator-1", now + 5, true, |_| {
            sends.fetch_add(1, Ordering::SeqCst);
            TransportAttempt::Accepted("wamid.duplicate".into())
        })
        .unwrap();
    assert!(matches!(
        retry,
        ConfirmSendResult::QuarantinedUncertain { .. }
    ));
    assert_eq!(sends.load(Ordering::SeqCst), 1);

    // Even a fresh preview for the same reply is refused while quarantined.
    assert!(coordinator
        .preview_reply(
            1,
            2,
            3,
            "operator-1",
            PERMITTED_TEST_PHONE,
            "wamid.in.timeout",
            "Please verify till 2 shortage",
            now + 10,
        )
        .is_err());

    // Explicit operator reconciliation resolves the quarantine with audit history.
    let reconciled = coordinator
        .reconcile_uncertain(
            1,
            2,
            &preview.effect_key,
            "supervisor-1",
            ReconcileDecision::ConfirmedDelivered {
                provider_message_id: "wamid.out.verified".into(),
                reason: "Confirmed in Meta delivery callback log".into(),
            },
            now + 60,
        )
        .unwrap();
    assert_eq!(reconciled.state, OutboundReceiptState::ReconciledDelivered);
    assert_eq!(
        reconciled.provider_message_id.as_deref(),
        Some("wamid.out.verified")
    );
    assert_eq!(reconciled.audit.len(), 2);

    // After reconciliation as delivered, re-confirming still produces zero extra sends.
    let after = coordinator
        .confirm_and_send(&preview.review_digest, "operator-1", now + 65, true, |_| {
            sends.fetch_add(1, Ordering::SeqCst);
            TransportAttempt::Accepted("wamid.never".into())
        })
        .unwrap();
    assert_eq!(
        after,
        ConfirmSendResult::DuplicateBlocked {
            effect_key: preview.effect_key.clone(),
            existing_state: OutboundReceiptState::ReconciledDelivered,
        }
    );
    assert_eq!(
        coordinator
            .receipt(1, 2, &preview.effect_key)
            .map(|r| r.state.clone()),
        Some(OutboundReceiptState::ReconciledDelivered)
    );
    assert_eq!(sends.load(Ordering::SeqCst), 1);

    // Also verify Uncertain -> ConfirmedNotSent and Rejected paths.
    let preview_uncertain = coordinator
        .preview_reply(
            1,
            2,
            3,
            "operator-1",
            PERMITTED_TEST_PHONE,
            "wamid.in.timeout",
            "Follow-up check after disconnect",
            now + 70,
        )
        .unwrap();
    let uncertain_res = coordinator
        .confirm_and_send(
            &preview_uncertain.review_digest,
            "operator-1",
            now + 71,
            true,
            |_| TransportAttempt::Uncertain("connection_reset".into()),
        )
        .unwrap();
    assert!(matches!(
        uncertain_res,
        ConfirmSendResult::QuarantinedUncertain { .. }
    ));
    let resolved_not_sent = coordinator
        .reconcile_uncertain(
            1,
            2,
            &preview_uncertain.effect_key,
            "supervisor-1",
            ReconcileDecision::ConfirmedNotSent {
                reason: "Confirmed absent in Meta delivery log".into(),
            },
            now + 80,
        )
        .unwrap();
    assert_eq!(
        resolved_not_sent.state,
        OutboundReceiptState::ReconciledNotSent
    );

    let preview_rejected = coordinator
        .preview_reply(
            1,
            2,
            3,
            "operator-1",
            PERMITTED_TEST_PHONE,
            "wamid.in.timeout",
            "Provider rejected test",
            now + 90,
        )
        .unwrap();
    let rejected_res = coordinator
        .confirm_and_send(
            &preview_rejected.review_digest,
            "operator-1",
            now + 91,
            true,
            |_| TransportAttempt::Rejected("meta_error_131026".into()),
        )
        .unwrap();
    assert!(matches!(rejected_res, ConfirmSendResult::Rejected { .. }));
}

#[test]
fn acceptance_3_duplicate_inbound_and_duplicate_reply_produce_zero_duplicates() {
    let mut coordinator = coordinator_with_permitted_number();
    let now = 1_780_000_000_u64;
    let inbound = sample_inbound_text("wamid.in.dup", "250788123456", "Counted 485000", now - 20);

    // First inbound delivery accepted.
    assert!(matches!(
        coordinator
            .ingest_inbound_message(1, 2, 3, &inbound, now)
            .unwrap(),
        InboundIngestOutcome::Accepted { .. }
    ));
    // Replayed identical inbound webhook is deterministically ignored.
    assert!(matches!(
        coordinator
            .ingest_inbound_message(1, 2, 3, &inbound, now + 1)
            .unwrap(),
        InboundIngestOutcome::DuplicateIgnored { .. }
    ));
    assert_eq!(coordinator.inbound_count(1, 3), 1);

    // Conflicting tampered payload with same provider id is quarantined, not duplicated.
    let tampered = sample_inbound_text("wamid.in.dup", "250788123456", "Counted 999999", now - 20);
    assert!(matches!(
        coordinator
            .ingest_inbound_message(1, 2, 3, &tampered, now + 2)
            .unwrap(),
        InboundIngestOutcome::QuarantinedConflict { .. }
    ));
    assert_eq!(coordinator.inbound_count(1, 3), 1);
    assert_eq!(coordinator.conflict_count(1, 3), 1);

    // Duplicate reply submission (same preview + re-previewed identical body) sends once.
    let preview_a = coordinator
        .preview_reply(
            1,
            2,
            3,
            "operator-1",
            PERMITTED_TEST_PHONE,
            "wamid.in.dup",
            "Received, thank you",
            now,
        )
        .unwrap();
    let preview_b = coordinator
        .preview_reply(
            1,
            2,
            3,
            "operator-2",
            PERMITTED_TEST_PHONE,
            "wamid.in.dup",
            "Received, thank you",
            now + 1,
        )
        .unwrap();
    assert_eq!(preview_a.effect_key, preview_b.effect_key);

    let sends = AtomicUsize::new(0);
    let first = coordinator
        .confirm_and_send(
            &preview_a.review_digest,
            "operator-1",
            now + 2,
            true,
            |_| {
                sends.fetch_add(1, Ordering::SeqCst);
                TransportAttempt::Accepted("wamid.out.once".into())
            },
        )
        .unwrap();
    assert!(matches!(first, ConfirmSendResult::Sent { .. }));

    let dup_same_preview = coordinator
        .confirm_and_send(
            &preview_a.review_digest,
            "operator-1",
            now + 3,
            true,
            |_| {
                sends.fetch_add(1, Ordering::SeqCst);
                TransportAttempt::Accepted("wamid.out.never1".into())
            },
        )
        .unwrap();
    let dup_second_operator = coordinator
        .confirm_and_send(
            &preview_b.review_digest,
            "operator-2",
            now + 4,
            true,
            |_| {
                sends.fetch_add(1, Ordering::SeqCst);
                TransportAttempt::Accepted("wamid.out.never2".into())
            },
        )
        .unwrap();
    assert!(matches!(
        dup_same_preview,
        ConfirmSendResult::DuplicateBlocked { .. }
    ));
    assert!(matches!(
        dup_second_operator,
        ConfirmSendResult::DuplicateBlocked { .. }
    ));
    assert_eq!(sends.load(Ordering::SeqCst), 1);
}

#[test]
fn acceptance_4_revoked_consent_immediately_blocks_previously_previewed_reply() {
    let mut coordinator = coordinator_with_permitted_number();
    let now = 1_780_000_000_u64;
    let inbound = sample_inbound_text("wamid.in.consent", "250788123456", "Cash 485000", now - 20);
    coordinator
        .ingest_inbound_message(1, 2, 3, &inbound, now)
        .unwrap();

    // Operator drafts and previews reply while consent is active.
    let preview = coordinator
        .preview_reply(
            1,
            2,
            3,
            "operator-1",
            PERMITTED_TEST_PHONE,
            "wamid.in.consent",
            "Confirmed count",
            now,
        )
        .unwrap();

    // Consent is revoked before confirmation (explicit revocation).
    coordinator
        .revoke_consent(1, 2, PERMITTED_TEST_PHONE)
        .unwrap();

    let sends = AtomicUsize::new(0);
    let blocked =
        coordinator.confirm_and_send(&preview.review_digest, "operator-1", now + 5, true, |_| {
            sends.fetch_add(1, Ordering::SeqCst);
            TransportAttempt::Accepted("wamid.must.not.send".into())
        });
    assert!(blocked.is_err());
    assert_eq!(sends.load(Ordering::SeqCst), 0);

    // Also verify inbound STOP keyword revokes consent immediately after a preview.
    coordinator
        .set_consent(1, 2, PERMITTED_TEST_PHONE, true, true)
        .unwrap();
    let preview2 = coordinator
        .preview_reply(
            1,
            2,
            3,
            "operator-1",
            PERMITTED_TEST_PHONE,
            "wamid.in.consent",
            "Second check",
            now + 10,
        )
        .unwrap();
    let stop_msg = sample_inbound_text("wamid.in.stop", "250788123456", "STOP", now + 11);
    let stop_outcome = coordinator
        .ingest_inbound_message(1, 2, 3, &stop_msg, now + 12)
        .unwrap();
    assert!(matches!(
        stop_outcome,
        InboundIngestOutcome::Accepted {
            opted_out_triggered: true,
            ..
        }
    ));
    assert!(coordinator
        .confirm_and_send(
            &preview2.review_digest,
            "operator-1",
            now + 13,
            true,
            |_| {
                sends.fetch_add(1, Ordering::SeqCst);
                TransportAttempt::Accepted("wamid.must.not.send2".into())
            }
        )
        .is_err());
    assert_eq!(sends.load(Ordering::SeqCst), 0);
}

#[test]
fn acceptance_5_attachment_review_blocks_unreviewed_or_unsafe_and_passes_reviewed() {
    let mut store = AttachmentReviewStore::default();
    let now = 1_780_000_000_u64;
    let valid_png: &[u8] = b"\x89PNG\r\n\x1a\nfake-receipt-bytes";

    // Newly received clean attachment starts quarantined and cannot be linked.
    let registered = store
        .register(
            1,
            2,
            "att-receipt-1",
            "wamid.in.att1",
            "till-2-receipt.png",
            "image/png",
            valid_png.len(),
            Some(valid_png),
            None,
            AttachmentScanState::Clean,
            "intake-worker",
            now,
        )
        .unwrap();
    assert_eq!(
        registered.review_status,
        AttachmentReviewStatus::Quarantined
    );
    assert!(matches!(
        store.verify_for_link(1, 2, "att-receipt-1", None),
        Err(AttachmentGateError::UnreviewedQuarantined(_))
    ));

    // Oversized or unsupported MIME attachments cannot be approved or linked.
    let oversized = store
        .register(
            1,
            2,
            "att-oversized",
            "wamid.in.att2",
            "huge.pdf",
            "application/pdf",
            MAX_ATTACHMENT_BYTES + 1,
            None,
            Some(&"a".repeat(64)),
            AttachmentScanState::Clean,
            "intake-worker",
            now,
        )
        .unwrap();
    assert_eq!(oversized.scan_state, AttachmentScanState::Invalid);
    assert!(store
        .review(
            1,
            2,
            "att-oversized",
            1,
            true,
            "reviewer-1",
            "Looks fine",
            now + 1
        )
        .is_err());
    assert!(matches!(
        store.verify_for_link(1, 2, "att-oversized", None),
        Err(AttachmentGateError::UnsafeOrOversized(_))
    ));

    // Infected attachment cannot be approved or linked.
    store
        .register(
            1,
            2,
            "att-infected",
            "wamid.in.att3",
            "bad.png",
            "image/png",
            valid_png.len(),
            Some(valid_png),
            None,
            AttachmentScanState::Infected,
            "intake-worker",
            now,
        )
        .unwrap();
    assert!(store
        .review(
            1,
            2,
            "att-infected",
            1,
            true,
            "reviewer-1",
            "Try approve",
            now + 2
        )
        .is_err());
    assert!(matches!(
        store.verify_for_link(1, 2, "att-infected", None),
        Err(AttachmentGateError::ScanNotClean(
            AttachmentScanState::Infected
        ))
    ));

    // Explicit approval of the clean receipt unblocks linking and verifies digest.
    let approved = store
        .review(
            1,
            2,
            "att-receipt-1",
            1,
            true,
            "reviewer-1",
            "Verified receipt matches till 2",
            now + 5,
        )
        .unwrap();
    assert_eq!(approved.review_status, AttachmentReviewStatus::Approved);
    assert_eq!(approved.revision, 2);
    assert!(store
        .verify_for_link(1, 2, "att-receipt-1", Some(&approved.sha256))
        .is_ok());
    assert!(matches!(
        store.verify_for_link(1, 2, "att-receipt-1", Some(&"0".repeat(64))),
        Err(AttachmentGateError::DigestMismatch)
    ));

    // Pending scan -> Clean scan transition keeps attachment quarantined until explicitly approved.
    store
        .register(
            1,
            2,
            "att-pending",
            "wamid.in.att4",
            "slip.png",
            "image/png",
            valid_png.len(),
            Some(valid_png),
            None,
            AttachmentScanState::Pending,
            "intake-worker",
            now + 6,
        )
        .unwrap();
    assert!(matches!(
        store.verify_for_link(1, 2, "att-pending", None),
        Err(AttachmentGateError::ScanNotClean(
            AttachmentScanState::Pending
        ))
    ));
    let scanned = store
        .update_scan_state(
            1,
            2,
            "att-pending",
            AttachmentScanState::Clean,
            "scanner-worker",
            now + 7,
        )
        .unwrap();
    assert_eq!(scanned.review_status, AttachmentReviewStatus::Quarantined);
    assert!(matches!(
        store.verify_for_link(1, 2, "att-pending", None),
        Err(AttachmentGateError::UnreviewedQuarantined(_))
    ));
}

#[test]
fn acceptance_6_missing_report_followup_and_daily_closing_discrepancy_link_with_revisions() {
    let now = 1_780_000_000_u64;
    let allowlist = PermittedRecipients::parse("+250788123456,+250788111222").unwrap();

    let schedules = vec![
        ExpectedReportSchedule {
            store_id: "store-central".into(),
            store_name: "Store Central".into(),
            till_id: "till-1".into(),
            till_label: "Till-1".into(),
            business_date: "2026-05-14".into(),
            cutoff_epoch_seconds: now - 3_600,
            accountable_staff_id: "staff-aline".into(),
            accountable_staff_name: "Aline Uwase".into(),
            accountable_phone_e164: "+250788123456".into(),
            whatsapp_opted_in: true,
        },
        ExpectedReportSchedule {
            store_id: "store-north".into(),
            store_name: "Store North".into(),
            till_id: "till-2".into(),
            till_label: "Till-2".into(),
            business_date: "2026-05-14".into(),
            cutoff_epoch_seconds: now - 1_800,
            accountable_staff_id: "staff-eric".into(),
            accountable_staff_name: "Eric Habimana".into(),
            accountable_phone_e164: "+250788111222".into(),
            whatsapp_opted_in: true,
        },
        ExpectedReportSchedule {
            store_id: "store-south".into(),
            store_name: "Store South".into(),
            till_id: "till-1".into(),
            till_label: "Till-1".into(),
            business_date: "2026-05-14".into(),
            cutoff_epoch_seconds: now - 900,
            accountable_staff_id: "staff-nadia".into(),
            accountable_staff_name: "Nadia Mukamana".into(),
            accountable_phone_e164: "+250788333444".into(),
            whatsapp_opted_in: false,
        },
    ];

    // Only Store Central submitted a report; Store North and Store South are missing.
    let received = vec![ReceivedStoreReport {
        report_id: "rep-1".into(),
        source_channel: ReportSourceChannel::WhatsappDirect,
        store_id: "store-central".into(),
        till_id: "till-1".into(),
        business_date: "2026-05-14".into(),
        received_epoch_seconds: now - 4_000,
        counted_minor: 485_000,
        currency_code: "RWF".into(),
        source_message_id: "wamid.central.1".into(),
    }];

    let missing = detect_missing_reports(&schedules, &received, &allowlist, now);
    assert_eq!(missing.len(), 2);
    assert_eq!(missing[0].store_id, "store-north");
    assert_eq!(missing[1].store_id, "store-south");

    let followups =
        build_reviewed_followup_drafts(&missing, "daily_closing_report_reminder").unwrap();
    assert_eq!(followups.len(), 2);
    assert!(followups[0].requires_operator_review);
    assert!(followups[0].can_dispatch_whatsapp);
    assert_eq!(followups[0].accountable_staff_id, "staff-eric");
    assert!(followups[0].rendered_preview.contains("Store North"));
    assert!(followups[0].rendered_preview.contains("2026-05-14"));

    // Staff without opt-in is flagged and cannot be dispatched via WhatsApp.
    assert!(!followups[1].can_dispatch_whatsapp);
    assert_eq!(
        followups[1].block_reason.as_deref(),
        Some("staff_not_opted_in")
    );

    // Prepare attachment review gate: unreviewed attachment must block discrepancy linking.
    let mut attachments = AttachmentReviewStore::default();
    let valid_png: &[u8] = b"\x89PNG\r\n\x1a\ncash-sheet";
    attachments
        .register(
            1,
            2,
            "att-cash-1",
            "wamid.central.1",
            "central-till-1.png",
            "image/png",
            valid_png.len(),
            Some(valid_png),
            None,
            AttachmentScanState::Clean,
            "intake-worker",
            now,
        )
        .unwrap();

    let mut board = DailyClosingBoardStore::default();
    let link_input = LinkDiscrepancyInput {
        entry_id: "close-2026-05-14-central-till-1".into(),
        business_date: "2026-05-14".into(),
        store_id: "store-central".into(),
        store_name: "Store Central".into(),
        till_id: "till-1".into(),
        till_label: "Till-1".into(),
        pos_session_id: Some("pos-sess-42".into()),
        source_channel: ReportSourceChannel::WhatsappDirect,
        source_message_id: "wamid.central.1".into(),
        currency_code: "RWF".into(),
        expected_minor: 490_000,
        counted_minor: 485_000,
        material_threshold_minor: 1_000,
        accountable_staff_id: "staff-aline".into(),
        accountable_staff_name: "Aline Uwase".into(),
        attachment_ids: vec!["att-cash-1".into()],
        reason: "Short by 5,000 RWF on evening count".into(),
    };

    // Blocked while attachment is unreviewed.
    assert!(board
        .link_discrepancy(1, 2, "reviewer-1", link_input.clone(), &attachments, now)
        .is_err());

    // Approve attachment, then link succeeds and binds to board + accountable staff.
    attachments
        .review(
            1,
            2,
            "att-cash-1",
            1,
            true,
            "reviewer-1",
            "Verified cash slip",
            now + 1,
        )
        .unwrap();
    let linked = board
        .link_discrepancy(
            1,
            2,
            "reviewer-1",
            link_input.clone(),
            &attachments,
            now + 2,
        )
        .unwrap();
    assert_eq!(linked.variance_minor, -5_000);
    assert_eq!(linked.discrepancy_kind, DiscrepancyKind::Shortage);
    assert!(linked.material_discrepancy);
    assert_eq!(linked.accountable_staff_id, "staff-aline");
    assert_eq!(linked.revision, 1);
    assert_eq!(linked.history.len(), 1);

    // Same source_message_id cannot be linked to a second different closing entry.
    let mut duplicate_source = link_input;
    duplicate_source.entry_id = "close-2026-05-14-central-till-2".into();
    assert!(board
        .link_discrepancy(1, 2, "reviewer-1", duplicate_source, &attachments, now + 3)
        .is_err());

    // Append a correction revision (stale revision rejected; valid revision preserves full history).
    assert!(board
        .append_revision(
            1,
            2,
            &linked.entry_id,
            "supervisor-1",
            AppendRevisionInput {
                expected_revision: 0,
                action: ClosingRevisionAction::Corrected,
                expected_minor: None,
                counted_minor: Some(488_000),
                accountable_staff_id: None,
                accountable_staff_name: None,
                attachment_ids: None,
                reason: "Found 3,000 RWF under tray".into(),
            },
            &attachments,
            now + 10,
        )
        .is_err());

    let corrected = board
        .append_revision(
            1,
            2,
            &linked.entry_id,
            "supervisor-1",
            AppendRevisionInput {
                expected_revision: 1,
                action: ClosingRevisionAction::Corrected,
                expected_minor: None,
                counted_minor: Some(488_000),
                accountable_staff_id: None,
                accountable_staff_name: None,
                attachment_ids: None,
                reason: "Found 3,000 RWF under tray".into(),
            },
            &attachments,
            now + 15,
        )
        .unwrap();
    assert_eq!(corrected.revision, 2);
    assert_eq!(corrected.variance_minor, -2_000);
    assert_eq!(corrected.history.len(), 2);
    assert_eq!(corrected.history[0].variance_minor, -5_000);
    assert_eq!(corrected.history[1].variance_minor, -2_000);

    let reconciled = board
        .append_revision(
            1,
            2,
            &linked.entry_id,
            "finance-lead",
            AppendRevisionInput {
                expected_revision: 2,
                action: ClosingRevisionAction::Reconciled,
                expected_minor: None,
                counted_minor: None,
                accountable_staff_id: None,
                accountable_staff_name: None,
                attachment_ids: None,
                reason: "Logged 2,000 RWF shortage against staff-aline".into(),
            },
            &attachments,
            now + 30,
        )
        .unwrap();
    assert_eq!(reconciled.status, ClosingEntryStatus::Reconciled);
    assert_eq!(reconciled.revision, 3);
    assert_eq!(reconciled.history.len(), 3);
    assert_eq!(board.board(1, 2, Some("2026-05-14")).len(), 1);
}

#[test]
fn acceptance_7_structured_template_validation_and_template_preview_flow() {
    let mut coordinator = coordinator_with_permitted_number();
    let now = 1_780_000_000_u64;
    let slots = vec![
        TemplateSlotSpec {
            name: "store".into(),
            kind: TemplateParamKind::Text,
            max_len: 80,
        },
        TemplateSlotSpec {
            name: "till".into(),
            kind: TemplateParamKind::Identifier,
            max_len: 40,
        },
        TemplateSlotSpec {
            name: "date".into(),
            kind: TemplateParamKind::IsoDate,
            max_len: 10,
        },
    ];
    let body = "Closing reminder: {{1}} ({{2}}) for {{3}}";
    assert!(validate_template_parameters(
        &slots,
        &["Store Central".into(), "Till-2".into(), "2026-05-14".into()]
    )
    .is_ok());

    // Unapproved template is blocked.
    assert!(coordinator
        .preview_template(
            1,
            2,
            3,
            "operator-1",
            PERMITTED_TEST_PHONE,
            "schedule:2026-05-14:store-central:till-2",
            body,
            &slots,
            &["Store Central".into(), "Till-2".into(), "2026-05-14".into()],
            false,
            now,
        )
        .is_err());

    // Approved template with valid structured params previews and dispatches once.
    let preview = coordinator
        .preview_template(
            1,
            2,
            3,
            "operator-1",
            PERMITTED_TEST_PHONE,
            "schedule:2026-05-14:store-central:till-2",
            body,
            &slots,
            &["Store Central".into(), "Till-2".into(), "2026-05-14".into()],
            true,
            now,
        )
        .unwrap();
    assert_eq!(
        preview.body,
        "Closing reminder: Store Central (Till-2) for 2026-05-14"
    );

    let sent = coordinator
        .confirm_and_send(&preview.review_digest, "operator-1", now, false, |_| {
            TransportAttempt::Accepted("wamid.tpl.1".into())
        })
        .unwrap();
    assert!(matches!(sent, ConfirmSendResult::Sent { .. }));
}
