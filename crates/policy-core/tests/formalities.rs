use lumiere_policy_core::formalities::{
    decide, Action, Actor, Authority, Command, Decision, Occurrence, OccurrenceKey, Proof, Receipt,
    Rejection, Scope, State,
};

const PREPARER: Actor = [1; 32];
const REVIEWER: Actor = [2; 32];
const SCOPE: Scope = Scope {
    organization_id: 1,
    company_id: 7,
};
const KEY: OccurrenceKey = OccurrenceKey {
    scope: SCOPE,
    obligation_id: 17,
    occurrence_id: 21,
};
const FILE: Proof = Proof {
    scope: SCOPE,
    document_id: 12,
    version_id: 3,
    sha256: [7; 32],
};

fn authority(actor: Actor) -> Authority {
    Authority {
        scope: SCOPE,
        actor,
        can_manage: actor == PREPARER,
        can_prepare: actor == PREPARER,
        can_verify: actor == REVIEWER,
        eligible_assignment: Some((PREPARER, REVIEWER)),
        current_proof: Some(FILE),
        now_micros: 42,
    }
}

fn command(action: Action, expected_revision: u64) -> Command {
    Command {
        key: KEY,
        request_id: format!("attempt-{expected_revision}"),
        expected_revision,
        action,
    }
}

fn create() -> Command {
    command(
        Action::Create {
            title: "Permit renewal".into(),
            due_micros: 100,
            owner: PREPARER,
            reviewer: REVIEWER,
        },
        0,
    )
}

fn apply(auth: &Authority, row: Option<&Occurrence>, cmd: Command) -> Receipt {
    let Decision::Append(receipt) = decide(auth, row, None, cmd).expect("authorized transition")
    else {
        panic!("unexpected replay");
    };
    *receipt
}

fn review_history() -> Vec<Receipt> {
    let owner = authority(PREPARER);
    let initial = apply(&owner, None, create());
    let proof = apply(
        &owner,
        Some(&initial.outcome),
        command(
            Action::Attach {
                document_id: FILE.document_id,
                version_id: FILE.version_id,
            },
            1,
        ),
    );
    let review = apply(
        &owner,
        Some(&proof.outcome),
        command(Action::RequestReview, 2),
    );
    vec![initial, proof, review]
}

#[test]
fn independent_review_roundtrips_and_correction_preserves_previous_proof() {
    let history = review_history();
    let verified = apply(
        &authority(REVIEWER),
        Some(&history[2].outcome),
        command(Action::Verify, 3),
    );
    let saved = serde_json::to_vec(&verified).expect("encode receipt");
    let restored: Receipt = serde_json::from_slice(&saved).expect("reload receipt");
    assert_eq!(restored, verified);
    assert_eq!(restored.outcome.state, State::Verified);
    let correction = apply(
        &authority(PREPARER),
        Some(&restored.outcome),
        command(
            Action::Correct {
                reason: "Wrong reporting period".into(),
            },
            4,
        ),
    );
    assert_eq!(correction.outcome.proof, None);
    assert_eq!(correction.outcome.state, State::Open);
    assert_eq!(restored.outcome.proof, Some(FILE));
    assert_eq!(
        decide(
            &authority(REVIEWER),
            Some(&correction.outcome),
            Some(&verified),
            command(Action::Verify, 3)
        ),
        Ok(Decision::Replay { revision: 4 })
    );
}

#[test]
fn conflicts_and_foreign_receipts_fail_without_overwriting_newer_work() {
    let history = review_history();
    let row = &history[2].outcome;
    let owner = authority(PREPARER);
    let stale = command(
        Action::Cancel {
            reason: "duplicate".into(),
        },
        1,
    );
    assert_eq!(
        decide(&owner, Some(row), None, stale.clone()),
        Err(Rejection::StaleRevision)
    );
    assert_eq!(
        decide(&owner, Some(row), Some(&history[1]), stale),
        Err(Rejection::RequestConflict)
    );
    for scope in [
        Scope {
            company_id: 9,
            ..SCOPE
        },
        Scope {
            organization_id: 2,
            ..SCOPE
        },
    ] {
        let foreign = Authority {
            scope,
            ..authority(PREPARER)
        };
        assert_eq!(
            decide(&foreign, Some(row), Some(&history[0]), create()),
            Err(Rejection::Unavailable)
        );
    }
}

#[test]
fn verification_requires_a_current_independent_reviewer_and_the_exact_file() {
    let history = review_history();
    let row = &history[2].outcome;
    let verify = |auth: &Authority| decide(auth, Some(row), None, command(Action::Verify, 3));
    for actor in [PREPARER, [9; 32]] {
        assert_eq!(
            verify(&Authority {
                can_verify: true,
                ..authority(actor)
            }),
            Err(Rejection::Unavailable)
        );
    }
    assert_eq!(
        verify(&Authority {
            can_verify: false,
            ..authority(REVIEWER)
        }),
        Err(Rejection::Unavailable)
    );
    for current_proof in [
        None,
        Some(Proof {
            version_id: 4,
            ..FILE
        }),
        Some(Proof {
            sha256: [8; 32],
            ..FILE
        }),
        Some(Proof {
            scope: Scope {
                company_id: 42,
                ..SCOPE
            },
            ..FILE
        }),
    ] {
        assert_eq!(
            verify(&Authority {
                current_proof,
                ..authority(REVIEWER)
            }),
            Err(Rejection::ProofRequired)
        );
    }
}

#[test]
fn proof_must_be_scoped_and_reassignment_revokes_the_previous_attachment() {
    let history = review_history();
    let initial = &history[0].outcome;
    let owner = authority(PREPARER);
    assert_eq!(
        decide(
            &owner,
            Some(initial),
            None,
            command(Action::RequestReview, 1)
        ),
        Err(Rejection::ProofRequired)
    );
    let foreign = Proof {
        scope: Scope {
            company_id: 42,
            ..SCOPE
        },
        ..FILE
    };
    let other = Authority {
        current_proof: Some(foreign),
        ..authority(PREPARER)
    };
    assert_eq!(
        decide(&other, Some(initial), None, history[1].command.clone()),
        Err(Rejection::ProofRequired)
    );
    let assign = command(
        Action::Assign {
            owner: [3; 32],
            reviewer: REVIEWER,
        },
        2,
    );
    let prepared = &history[1].outcome;
    assert_eq!(
        decide(&owner, Some(prepared), None, assign.clone()),
        Err(Rejection::Unavailable)
    );
    let manager = Authority {
        eligible_assignment: Some(([3; 32], REVIEWER)),
        ..owner
    };
    assert!(apply(&manager, Some(prepared), assign)
        .outcome
        .proof
        .is_none());
}

#[test]
fn waiver_and_cancellation_require_reasons_and_cannot_verify_a_case() {
    let owner = authority(PREPARER);
    let initial = apply(&owner, None, create()).outcome;
    assert_eq!(
        decide(
            &owner,
            Some(&initial),
            None,
            command(Action::Waive { reason: " ".into() }, 1)
        ),
        Err(Rejection::InvalidRequest)
    );
    for (action, state) in [
        (
            Action::Waive {
                reason: "Exempt".into(),
            },
            State::Waived,
        ),
        (
            Action::Cancel {
                reason: "Duplicate".into(),
            },
            State::Cancelled,
        ),
    ] {
        let outcome = apply(&owner, Some(&initial), command(action, 1)).outcome;
        assert_eq!(outcome.state, state);
        assert_eq!(
            decide(
                &authority(REVIEWER),
                Some(&outcome),
                None,
                command(Action::Verify, 2)
            ),
            Err(Rejection::InvalidTransition)
        );
    }
}

#[test]
fn retry_after_proof_access_is_revoked_is_unavailable() {
    let history = review_history();
    let revoked = Authority {
        current_proof: None,
        ..authority(PREPARER)
    };
    let request = &history[2];
    assert_eq!(
        decide(
            &revoked,
            Some(&request.outcome),
            Some(request),
            request.command.clone()
        ),
        Err(Rejection::ProofRequired)
    );
}

#[test]
fn untrusted_requests_cannot_supply_authority() {
    let mut value = serde_json::to_value(create()).expect("command");
    value["can_verify"] = true.into();
    assert!(serde_json::from_value::<Command>(value).is_err());
    let owner = authority(PREPARER);
    let mut invalid = create();
    invalid.request_id = " ".into();
    assert_eq!(
        decide(&owner, None, None, invalid),
        Err(Rejection::InvalidRequest)
    );
}

#[test]
fn reminder_preferences_never_extend_the_legal_cutoff() {
    let owner = authority(PREPARER);
    let initial = apply(&owner, None, create()).outcome;
    for action in [
        Action::Snooze { until_micros: 99 },
        Action::Acknowledge,
        Action::ReminderConsent { enabled: false },
        Action::Escalate {
            reason: "No response".into(),
        },
    ] {
        let after = apply(&owner, Some(&initial), command(action, 1)).outcome;
        assert_eq!(after.due_micros, initial.due_micros);
        assert_eq!(after.state, State::Open);
    }
    for until_micros in [41, 42, 100, 101] {
        assert_eq!(
            decide(
                &owner,
                Some(&initial),
                None,
                command(Action::Snooze { until_micros }, 1)
            ),
            Err(Rejection::InvalidTransition)
        );
    }
    for action in [
        Action::Rescheduled,
        Action::Extend {
            due_micros: 101,
            reason: "".into(),
            document_id: 12,
            version_id: 3,
        },
        Action::Extend {
            due_micros: 101,
            reason: "Granted".into(),
            document_id: 0,
            version_id: 3,
        },
    ] {
        assert_eq!(
            decide(&owner, Some(&initial), None, command(action, 1)),
            Err(Rejection::InvalidTransition)
        );
    }
    let extended = apply(
        &owner,
        Some(&initial),
        command(
            Action::Extend {
                due_micros: 101,
                reason: "Granted".into(),
                document_id: 12,
                version_id: 3,
            },
            1,
        ),
    );
    assert_eq!(extended.outcome.due_micros, 101);
}
#[test]
fn returning_work_requires_current_independent_authority_and_a_reason() {
    let history = review_history();
    let review = &history[2].outcome;
    let mut delegate = authority(REVIEWER);
    for action in [
        Action::RequestEvidence {
            reason: "Missing receipt".into(),
        },
        Action::Return {
            reason: "Wrong year".into(),
        },
    ] {
        let cmd = command(action, 3);
        delegate.can_verify = false;
        assert_eq!(
            decide(&delegate, Some(review), None, cmd.clone()),
            Err(Rejection::Unavailable)
        );
        assert_eq!(
            decide(&authority(PREPARER), Some(review), None, cmd.clone()),
            Err(Rejection::Unavailable)
        );
        delegate.can_verify = true;
        let after = apply(&delegate, Some(review), cmd).outcome;
        assert_eq!(after.state, State::Open);
        assert!(after.proof.is_none());
        assert_eq!(review.proof, Some(FILE));
    }
    assert_eq!(
        decide(
            &delegate,
            Some(review),
            None,
            command(
                Action::Return {
                    reason: "  ".into()
                },
                3
            )
        ),
        Err(Rejection::InvalidRequest)
    );
}
