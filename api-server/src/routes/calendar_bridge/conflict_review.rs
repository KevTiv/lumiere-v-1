//! Simultaneous edit conflict detection and deterministic resolution for two-way
//! calendar synchronization (`keep_local`, `keep_remote`, `merge`).
//!
//! When both the local ERP event and remote provider event changed relative to the
//! last synced baseline/ETag, this module ALWAYS routes to explicit conflict review
//! instead of silently overwriting either side.

use crate::error::ApiError;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};

/// A concrete time span in UTC with whole-second precision.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeSpan {
    pub start: DateTime<Utc>,
    pub stop: DateTime<Utc>,
}

impl TimeSpan {
    pub fn new(start: DateTime<Utc>, stop: DateTime<Utc>) -> Result<Self, ApiError> {
        if start >= stop
            || start.timestamp_subsec_nanos() != 0
            || stop.timestamp_subsec_nanos() != 0
        {
            return Err(ApiError::BadRequest(
                "Invalid calendar time span (start must precede stop with whole seconds)".into(),
            ));
        }
        Ok(Self { start, stop })
    }
}

/// Last known synchronized state of a linked event pair.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncBaseline {
    pub remote_id: String,
    pub version: String,
    pub span: TimeSpan,
}

/// Current state of the local ERP event.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalEventState {
    pub local_id: String,
    pub span: Option<TimeSpan>,
    pub cancelled: bool,
}

/// Current state of the remote provider event.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteEventState {
    pub remote_id: String,
    pub span: Option<TimeSpan>,
    pub version: Option<String>,
    pub cancelled: bool,
}

/// Explicit conflict record queued for operator review.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictCase {
    pub local_id: String,
    pub remote_id: String,
    pub baseline: SyncBaseline,
    pub local: LocalEventState,
    pub remote: RemoteEventState,
    pub suggested_merge: Option<TimeSpan>,
    pub reason: ConflictReason,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictReason {
    SimultaneousEdit,
    LocalEditRemoteDelete,
    LocalDeleteRemoteEdit,
    RevisionDrift,
}

/// User-selectable resolution strategy for a reviewed conflict.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "strategy", rename_all = "snake_case")]
pub enum ConflictResolution {
    KeepLocal,
    KeepRemote,
    Merge {
        start: DateTime<Utc>,
        stop: DateTime<Utc>,
    },
}

/// Deterministic sync decision for a single linked event.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SyncDecision {
    NoOp,
    PushLocal {
        local_id: String,
        remote_id: String,
        expected_version: String,
        target: TimeSpan,
    },
    CancelRemote {
        local_id: String,
        remote_id: String,
        expected_version: String,
    },
    ApplyRemote {
        local_id: String,
        remote_id: String,
        new_version: String,
        target: TimeSpan,
    },
    CancelLocal {
        local_id: String,
    },
    AdvanceBaseline {
        local_id: String,
        remote_id: String,
        new_version: Option<String>,
        span: Option<TimeSpan>,
    },
    ConflictReview(ConflictCase),
}

/// Concrete mutation plan produced after a user resolves a `ConflictCase`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ResolvedSyncAction {
    PushLocal {
        local_id: String,
        remote_id: String,
        expected_remote_version: Option<String>,
        target: TimeSpan,
    },
    CancelRemote {
        local_id: String,
        remote_id: String,
        expected_remote_version: String,
    },
    ApplyRemote {
        local_id: String,
        remote_id: String,
        new_version: String,
        target: TimeSpan,
    },
    CancelLocal {
        local_id: String,
    },
    ApplyMerged {
        local_id: String,
        remote_id: String,
        expected_remote_version: Option<String>,
        merged: TimeSpan,
    },
}

/// Computes a deterministic merged time span suggestion (union envelope bounded to 24 hours)
/// when both local and remote sides remain active.
pub fn suggest_merge_span(local: Option<TimeSpan>, remote: Option<TimeSpan>) -> Option<TimeSpan> {
    match (local, remote) {
        (Some(l), Some(r)) => {
            let start = l.start.min(r.start);
            let stop = l.stop.max(r.stop);
            if stop > start && stop - start <= Duration::hours(24) {
                Some(TimeSpan { start, stop })
            } else {
                Some(l)
            }
        }
        (Some(l), None) => Some(l),
        (None, Some(r)) => Some(r),
        (None, None) => None,
    }
}

/// Evaluates local and remote states against the last synced baseline & ETag/version.
/// Never silently overwrites either side when both sides changed.
pub fn detect_sync_decision(
    baseline: &SyncBaseline,
    local: &LocalEventState,
    remote: &RemoteEventState,
) -> SyncDecision {
    let local_active_span = if local.cancelled { None } else { local.span };
    let remote_active_span = if remote.cancelled { None } else { remote.span };

    let local_changed = local.cancelled || local_active_span != Some(baseline.span);
    let remote_version_changed = remote.version.as_deref() != Some(baseline.version.as_str());
    let remote_span_changed = remote.cancelled || remote_active_span != Some(baseline.span);
    let remote_changed = remote_span_changed || remote_version_changed;

    // Convergent edits: both sides ended up in the exact same state.
    if local_active_span == remote_active_span {
        if !local_changed && !remote_changed {
            return SyncDecision::NoOp;
        }
        return SyncDecision::AdvanceBaseline {
            local_id: local.local_id.clone(),
            remote_id: baseline.remote_id.clone(),
            new_version: remote.version.clone(),
            span: local_active_span,
        };
    }

    // Both sides diverged relative to baseline -> ALWAYS route to conflict review.
    if local_changed && remote_changed {
        let reason = if !local.cancelled && remote.cancelled {
            ConflictReason::LocalEditRemoteDelete
        } else if local.cancelled && !remote.cancelled {
            ConflictReason::LocalDeleteRemoteEdit
        } else if !remote_span_changed && remote_version_changed {
            ConflictReason::RevisionDrift
        } else {
            ConflictReason::SimultaneousEdit
        };
        return SyncDecision::ConflictReview(ConflictCase {
            local_id: local.local_id.clone(),
            remote_id: baseline.remote_id.clone(),
            baseline: baseline.clone(),
            local: local.clone(),
            remote: remote.clone(),
            suggested_merge: suggest_merge_span(local_active_span, remote_active_span),
            reason,
        });
    }

    // One-sided local change.
    if local_changed {
        return match local_active_span {
            Some(target) => SyncDecision::PushLocal {
                local_id: local.local_id.clone(),
                remote_id: baseline.remote_id.clone(),
                expected_version: baseline.version.clone(),
                target,
            },
            None => SyncDecision::CancelRemote {
                local_id: local.local_id.clone(),
                remote_id: baseline.remote_id.clone(),
                expected_version: baseline.version.clone(),
            },
        };
    }

    // One-sided remote change.
    match (remote_active_span, remote.version.clone()) {
        (Some(target), Some(new_version)) => SyncDecision::ApplyRemote {
            local_id: local.local_id.clone(),
            remote_id: baseline.remote_id.clone(),
            new_version,
            target,
        },
        (None, _) => SyncDecision::CancelLocal {
            local_id: local.local_id.clone(),
        },
        (Some(_), None) => SyncDecision::ConflictReview(ConflictCase {
            local_id: local.local_id.clone(),
            remote_id: baseline.remote_id.clone(),
            baseline: baseline.clone(),
            local: local.clone(),
            remote: remote.clone(),
            suggested_merge: suggest_merge_span(local_active_span, remote_active_span),
            reason: ConflictReason::RevisionDrift,
        }),
    }
}

/// Deterministically resolves a reviewed conflict case into concrete local/remote mutations.
pub fn resolve_conflict(
    conflict: &ConflictCase,
    resolution: &ConflictResolution,
    now: DateTime<Utc>,
) -> Result<ResolvedSyncAction, ApiError> {
    let horizon = now + Duration::days(30);
    let check_horizon = |span: TimeSpan| -> Result<(), ApiError> {
        if span.stop <= now || span.stop > horizon {
            return Err(ApiError::Conflict(
                "Resolved time span is outside the 30-day sync horizon".into(),
            ));
        }
        Ok(())
    };

    match resolution {
        ConflictResolution::KeepLocal => {
            if conflict.local.cancelled {
                let version = conflict
                    .remote
                    .version
                    .clone()
                    .ok_or_else(|| ApiError::Conflict("Remote event already deleted".into()))?;
                Ok(ResolvedSyncAction::CancelRemote {
                    local_id: conflict.local_id.clone(),
                    remote_id: conflict.remote_id.clone(),
                    expected_remote_version: version,
                })
            } else {
                let target = conflict
                    .local
                    .span
                    .ok_or_else(|| ApiError::BadRequest("Missing local event span".into()))?;
                check_horizon(target)?;
                Ok(ResolvedSyncAction::PushLocal {
                    local_id: conflict.local_id.clone(),
                    remote_id: conflict.remote_id.clone(),
                    expected_remote_version: conflict.remote.version.clone(),
                    target,
                })
            }
        }
        ConflictResolution::KeepRemote => {
            if conflict.remote.cancelled {
                Ok(ResolvedSyncAction::CancelLocal {
                    local_id: conflict.local_id.clone(),
                })
            } else {
                let target = conflict
                    .remote
                    .span
                    .ok_or_else(|| ApiError::BadRequest("Missing remote event span".into()))?;
                let new_version = conflict
                    .remote
                    .version
                    .clone()
                    .ok_or_else(|| ApiError::Conflict("Missing remote revision tag".into()))?;
                check_horizon(target)?;
                Ok(ResolvedSyncAction::ApplyRemote {
                    local_id: conflict.local_id.clone(),
                    remote_id: conflict.remote_id.clone(),
                    new_version,
                    target,
                })
            }
        }
        ConflictResolution::Merge { start, stop } => {
            if conflict.local.cancelled && conflict.remote.cancelled {
                return Err(ApiError::Conflict(
                    "Cannot merge when both local and remote events are cancelled".into(),
                ));
            }
            let merged = TimeSpan::new(*start, *stop)?;
            check_horizon(merged)?;
            Ok(ResolvedSyncAction::ApplyMerged {
                local_id: conflict.local_id.clone(),
                remote_id: conflict.remote_id.clone(),
                expected_remote_version: conflict.remote.version.clone(),
                merged,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ts(s: &str) -> DateTime<Utc> {
        s.parse::<DateTime<Utc>>().unwrap()
    }

    fn span(a: &str, b: &str) -> TimeSpan {
        TimeSpan::new(ts(a), ts(b)).unwrap()
    }

    #[test]
    fn detects_simultaneous_edits_without_silent_overwrite() {
        let base = SyncBaseline {
            remote_id: "rem-1".into(),
            version: "\"v1\"".into(),
            span: span("2030-05-02T09:00:00Z", "2030-05-02T10:00:00Z"),
        };
        let local = LocalEventState {
            local_id: "42".into(),
            span: Some(span("2030-05-02T11:00:00Z", "2030-05-02T12:00:00Z")),
            cancelled: false,
        };
        let remote = RemoteEventState {
            remote_id: "rem-1".into(),
            span: Some(span("2030-05-02T11:30:00Z", "2030-05-02T12:30:00Z")),
            version: Some("\"v2\"".into()),
            cancelled: false,
        };

        let decision = detect_sync_decision(&base, &local, &remote);
        let SyncDecision::ConflictReview(conflict) = decision else {
            panic!("expected conflict review, got {decision:?}");
        };
        assert_eq!(conflict.reason, ConflictReason::SimultaneousEdit);
        assert_eq!(
            conflict.suggested_merge,
            Some(span("2030-05-02T11:00:00Z", "2030-05-02T12:30:00Z"))
        );

        let now = ts("2030-05-01T00:00:00Z");

        // KeepLocal pushes local time with latest remote ETag.
        assert_eq!(
            resolve_conflict(&conflict, &ConflictResolution::KeepLocal, now).unwrap(),
            ResolvedSyncAction::PushLocal {
                local_id: "42".into(),
                remote_id: "rem-1".into(),
                expected_remote_version: Some("\"v2\"".into()),
                target: local.span.unwrap(),
            }
        );

        // KeepRemote applies remote time to local ERP.
        assert_eq!(
            resolve_conflict(&conflict, &ConflictResolution::KeepRemote, now).unwrap(),
            ResolvedSyncAction::ApplyRemote {
                local_id: "42".into(),
                remote_id: "rem-1".into(),
                new_version: "\"v2\"".into(),
                target: remote.span.unwrap(),
            }
        );

        // Merge applies merged window to both sides deterministically.
        let merged_resolution = ConflictResolution::Merge {
            start: ts("2030-05-02T11:00:00Z"),
            stop: ts("2030-05-02T12:30:00Z"),
        };
        assert_eq!(
            resolve_conflict(&conflict, &merged_resolution, now).unwrap(),
            ResolvedSyncAction::ApplyMerged {
                local_id: "42".into(),
                remote_id: "rem-1".into(),
                expected_remote_version: Some("\"v2\"".into()),
                merged: span("2030-05-02T11:00:00Z", "2030-05-02T12:30:00Z"),
            }
        );
    }

    #[test]
    fn detects_local_edit_vs_remote_delete_and_revision_drift() {
        let base = SyncBaseline {
            remote_id: "rem-1".into(),
            version: "\"v1\"".into(),
            span: span("2030-05-02T09:00:00Z", "2030-05-02T10:00:00Z"),
        };
        let local_moved = LocalEventState {
            local_id: "42".into(),
            span: Some(span("2030-05-02T14:00:00Z", "2030-05-02T15:00:00Z")),
            cancelled: false,
        };
        let remote_deleted = RemoteEventState {
            remote_id: "rem-1".into(),
            span: None,
            version: None,
            cancelled: true,
        };
        match detect_sync_decision(&base, &local_moved, &remote_deleted) {
            SyncDecision::ConflictReview(c) => {
                assert_eq!(c.reason, ConflictReason::LocalEditRemoteDelete);
            }
            other => panic!("expected LocalEditRemoteDelete, got {other:?}"),
        }

        // ETag changed even though remote timestamps match baseline while local changed -> RevisionDrift
        let remote_drifted = RemoteEventState {
            remote_id: "rem-1".into(),
            span: Some(base.span),
            version: Some("\"v2\"".into()),
            cancelled: false,
        };
        match detect_sync_decision(&base, &local_moved, &remote_drifted) {
            SyncDecision::ConflictReview(c) => {
                assert_eq!(c.reason, ConflictReason::RevisionDrift);
            }
            other => panic!("expected RevisionDrift, got {other:?}"),
        }
    }

    #[test]
    fn one_sided_and_convergent_edits_flow_cleanly() {
        let base = SyncBaseline {
            remote_id: "rem-1".into(),
            version: "\"v1\"".into(),
            span: span("2030-05-02T09:00:00Z", "2030-05-02T10:00:00Z"),
        };
        let unchanged_local = LocalEventState {
            local_id: "42".into(),
            span: Some(base.span),
            cancelled: false,
        };
        let unchanged_remote = RemoteEventState {
            remote_id: "rem-1".into(),
            span: Some(base.span),
            version: Some("\"v1\"".into()),
            cancelled: false,
        };
        assert_eq!(
            detect_sync_decision(&base, &unchanged_local, &unchanged_remote),
            SyncDecision::NoOp
        );

        let moved = span("2030-05-02T13:00:00Z", "2030-05-02T14:00:00Z");
        let convergent_local = LocalEventState {
            local_id: "42".into(),
            span: Some(moved),
            cancelled: false,
        };
        let convergent_remote = RemoteEventState {
            remote_id: "rem-1".into(),
            span: Some(moved),
            version: Some("\"v2\"".into()),
            cancelled: false,
        };
        assert_eq!(
            detect_sync_decision(&base, &convergent_local, &convergent_remote),
            SyncDecision::AdvanceBaseline {
                local_id: "42".into(),
                remote_id: "rem-1".into(),
                new_version: Some("\"v2\"".into()),
                span: Some(moved),
            }
        );
    }
}
