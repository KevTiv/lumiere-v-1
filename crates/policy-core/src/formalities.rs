//! Decision rules for one manual obligation occurrence. Reducer integration
//! must supply authentication, scoped lookups, live document resolution and
//! atomic persistence. No authority fields are deserialized from a command.
//! Keep command data separate from trusted authorization and source facts.

use serde::{Deserialize, Serialize};

pub type Actor = [u8; 32];

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Scope {
    pub organization_id: u64,
    pub company_id: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OccurrenceKey {
    pub scope: Scope,
    pub obligation_id: u64,
    pub occurrence_id: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct Proof {
    pub scope: Scope,
    pub document_id: u64,
    pub version_id: u64,
    pub sha256: [u8; 32],
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub enum State {
    Open,
    InReview,
    Verified,
    Waived,
    Cancelled,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct Occurrence {
    pub key: OccurrenceKey,
    pub revision: u64,
    pub title: String,
    pub due_micros: i64,
    pub created_by: Actor,
    pub owner: Actor,
    pub reviewer: Actor,
    pub proof: Option<Proof>,
    pub state: State,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub enum Action {
    Create {
        title: String,
        due_micros: i64,
        owner: Actor,
        reviewer: Actor,
    },
    Assign {
        owner: Actor,
        reviewer: Actor,
    },
    Attach {
        document_id: u64,
        version_id: u64,
    },
    RequestReview,
    Rescheduled,
    RequestEvidence {
        reason: String,
    },
    Return {
        reason: String,
    },
    Acknowledge,
    Snooze {
        until_micros: i64,
    },
    ReminderConsent {
        enabled: bool,
    },
    Escalate {
        reason: String,
    },
    Extend {
        due_micros: i64,
        reason: String,
        document_id: u64,
        version_id: u64,
    },
    Verify,
    Waive {
        reason: String,
    },
    Cancel {
        reason: String,
    },
    Correct {
        reason: String,
    },
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Command {
    pub key: OccurrenceKey,
    pub request_id: String,
    pub expected_revision: u64,
    pub action: Action,
}

/// Resolve for each attempt, including retries. The caller must enforce the
/// action-specific permission, module entitlement and current company access.
/// None for proof means unavailable, including withdrawal or denied file access.
pub struct Authority {
    pub scope: Scope,
    pub actor: Actor,
    pub can_manage: bool,
    pub can_prepare: bool,
    pub can_verify: bool,
    pub eligible_assignment: Option<(Actor, Actor)>,
    pub current_proof: Option<Proof>,
    pub now_micros: i64,
}

/// Private history. Persist the receipt and projection together. The unique
/// request identity is (scope, actor, request_id), independent of revision.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct Receipt {
    pub command: Command,
    pub actor: Actor,
    pub at_micros: i64,
    pub outcome: Occurrence,
}

#[derive(Debug, Eq, PartialEq)]
pub enum Decision {
    Append(Box<Receipt>),
    /// Return the original revision without writing the historical projection
    /// over a newer one. A replay discloses no file metadata.
    Replay {
        revision: u64,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Rejection {
    Unavailable,
    InvalidRequest,
    RequestConflict,
    StaleRevision,
    InvalidTransition,
    ProofRequired,
}

fn meaningful(text: &str, max_chars: usize) -> bool {
    !text.trim().is_empty() && text.chars().count() <= max_chars
}

fn check_assignment(auth: &Authority, owner: Actor, reviewer: Actor) -> Result<(), Rejection> {
    if auth.eligible_assignment != Some((owner, reviewer))
        || owner == reviewer
        || owner == [0; 32]
        || reviewer == [0; 32]
    {
        return Err(Rejection::Unavailable);
    }
    Ok(())
}

pub fn decide(
    auth: &Authority,
    current: Option<&Occurrence>,
    prior_request: Option<&Receipt>,
    command: Command,
) -> Result<Decision, Rejection> {
    use Action::*;
    use Rejection::*;
    let key = command.key;
    if key.scope != auth.scope
        || key.scope.organization_id == 0
        || key.scope.company_id == 0
        || key.obligation_id == 0
        || key.occurrence_id == 0
        || auth.actor == [0; 32]
        || current.is_some_and(|row| row.key != key)
    {
        return Err(Unavailable);
    }
    if command.request_id.is_empty()
        || command.request_id.len() > 128
        || !command
            .request_id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.:".contains(&c))
    {
        return Err(InvalidRequest);
    }
    let allowed = match &command.action {
        Attach { .. }
        | RequestReview
        | Acknowledge
        | Snooze { .. }
        | ReminderConsent { .. }
        | Escalate { .. } => auth.can_prepare && current.is_some_and(|row| row.owner == auth.actor),
        Verify | RequestEvidence { .. } | Return { .. } => {
            auth.can_verify
                && current.is_some_and(|row| {
                    row.reviewer == auth.actor
                        && row.owner != auth.actor
                        && row.created_by != auth.actor
                })
        }
        _ => auth.can_manage,
    };
    if !allowed {
        return Err(Unavailable);
    }
    if let Some(prior) = prior_request {
        if prior.actor != auth.actor || prior.command != command || prior.outcome.key != key {
            return Err(RequestConflict);
        }
        // Even a replay must not confirm a restricted or withdrawn attachment.
        if matches!(command.action, Attach { .. } | RequestReview | Verify) {
            require_current_proof(auth, &prior.outcome)?;
        }
        return Ok(Decision::Replay {
            revision: prior.outcome.revision,
        });
    }
    if current.map_or(0, |row| row.revision) != command.expected_revision {
        return Err(StaleRevision);
    }
    let mut row = match (current, &command.action) {
        (
            None,
            Create {
                title,
                due_micros,
                owner,
                reviewer,
            },
        ) => {
            if !meaningful(title, 240) {
                return Err(InvalidRequest);
            }
            check_assignment(auth, *owner, *reviewer)?;
            if auth.actor == *reviewer {
                return Err(Unavailable);
            }
            Occurrence {
                key,
                revision: 0,
                title: title.trim().to_owned(),
                due_micros: *due_micros,
                created_by: auth.actor,
                owner: *owner,
                reviewer: *reviewer,
                proof: None,
                state: State::Open,
            }
        }
        (Some(existing), action) => {
            let mut row = existing.clone();
            match action {
                Assign { owner, reviewer } if row.state == State::Open => {
                    check_assignment(auth, *owner, *reviewer)?;
                    if row.created_by == *reviewer {
                        return Err(Unavailable);
                    }
                    row.owner = *owner;
                    row.reviewer = *reviewer;
                    // Reassignment must never transfer the previous owner's file grant.
                    row.proof = None;
                }
                Attach {
                    document_id,
                    version_id,
                } if row.state == State::Open => {
                    let proof = auth
                        .current_proof
                        .filter(|p| {
                            p.scope == key.scope
                                && p.document_id == *document_id
                                && p.version_id == *version_id
                                && *document_id != 0
                                && *version_id != 0
                        })
                        .ok_or(ProofRequired)?;
                    row.proof = Some(proof);
                }
                RequestReview if row.state == State::Open => {
                    require_current_proof(auth, &row)?;
                    row.state = State::InReview;
                }
                RequestEvidence { reason } | Return { reason }
                    if row.state == State::InReview
                        || (matches!(action, RequestEvidence { .. })
                            && row.state == State::Open) =>
                {
                    if !meaningful(reason, 500) {
                        return Err(InvalidRequest);
                    }
                    row.state = State::Open;
                    row.proof = None;
                }
                Acknowledge | ReminderConsent { .. }
                    if matches!(row.state, State::Open | State::InReview) => {}
                Snooze { until_micros }
                    if row.state == State::Open
                        && *until_micros > auth.now_micros
                        && *until_micros < row.due_micros => {}
                Escalate { reason } if row.state == State::Open && meaningful(reason, 500) => {}
                Extend {
                    due_micros,
                    reason,
                    document_id,
                    version_id,
                } if row.state == State::Open
                    && *due_micros > row.due_micros
                    && meaningful(reason, 500)
                    && *document_id > 0
                    && *version_id > 0 =>
                {
                    row.due_micros = *due_micros;
                }
                Verify if row.state == State::InReview => {
                    require_current_proof(auth, &row)?;
                    row.state = State::Verified;
                }
                Waive { reason } | Cancel { reason } if row.state == State::Open => {
                    if !meaningful(reason, 500) {
                        return Err(InvalidRequest);
                    }
                    row.state = if matches!(action, Waive { .. }) {
                        State::Waived
                    } else {
                        State::Cancelled
                    };
                }
                Correct { reason } if row.state != State::Open => {
                    if !meaningful(reason, 500) {
                        return Err(InvalidRequest);
                    }
                    // Previous outcome and proof remain in the append-only receipt.
                    row.proof = None;
                    row.state = State::Open;
                }
                _ => return Err(InvalidTransition),
            }
            row
        }
        _ => return Err(InvalidTransition),
    };
    row.revision = row.revision.checked_add(1).ok_or(InvalidRequest)?;
    Ok(Decision::Append(Box::new(Receipt {
        command,
        actor: auth.actor,
        at_micros: auth.now_micros,
        outcome: row,
    })))
}

fn require_current_proof(auth: &Authority, row: &Occurrence) -> Result<(), Rejection> {
    if row
        .proof
        .is_some_and(|proof| proof.scope == row.key.scope && Some(proof) == auth.current_proof)
    {
        Ok(())
    } else {
        Err(Rejection::ProofRequired)
    }
}
