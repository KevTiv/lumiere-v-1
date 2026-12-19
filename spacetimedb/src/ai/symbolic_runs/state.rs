use super::*;
use sha2::{Digest, Sha256};

pub(super) fn digest(bytes: impl AsRef<[u8]>) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub(super) fn hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, b)| match index {
            8 | 13 | 18 | 23 => b == b'-',
            14 => b == b'4',
            19 => b"89ab".contains(&b),
            _ => b.is_ascii_hexdigit() && !b.is_ascii_uppercase(),
        })
}

pub(super) fn request_key(
    org: u64,
    company: u64,
    actor: Identity,
    id: &str,
) -> Result<String, String> {
    if !uuid(id) || org == 0 || company == 0 {
        return Err(DENIED.into());
    }
    Ok(digest(format!(
        "symbolic:intent:v1:{org}:{company}:{}:{id}",
        actor.to_hex()
    )))
}

impl ReserveAiSymbolicRunParams {
    pub(super) fn validate(&self) -> Result<(), String> {
        if self.company_id == 0
            || self.program_version_id == 0
            || self.placement_generation == 0
            || self.proposal_id == Some(0)
            || self.parent_run_id == Some(0)
            || !uuid(&self.observation)
            || !uuid(&self.nonce)
            || !uuid(&self.request_id)
            || self.observation == self.nonce
            || self.observation == self.request_id
            || self.nonce == self.request_id
            || self.month.len() != 7
            || !self.month.bytes().enumerate().all(|(i, b)| {
                if i == 4 {
                    b == b'-'
                } else {
                    b.is_ascii_digit()
                }
            })
            || self.month.starts_with("0000")
            || chrono::NaiveDate::parse_from_str(&format!("{}-01", self.month), "%Y-%m-%d").is_err()
            || self.timezone.is_empty()
            || self.timezone.len() > 64
            || self.timezone.parse::<chrono_tz::Tz>().is_err()
        {
            return Err(DENIED.into());
        }
        Ok(())
    }

    pub(super) fn matches(&self, row: &AiSymbolicRun) -> bool {
        row.company_id == self.company_id
            && row.program_version_id == self.program_version_id
            && row.proposal_id == self.proposal_id
            && row.parent_run_id == self.parent_run_id
            && row.month == self.month
            && row.timezone == self.timezone
            && row.placement_generation == self.placement_generation
            && row.observation == self.observation
            && row.nonce == self.nonce
    }
}

pub(super) enum Transition<'a> {
    Confirm,
    Claim,
    Pin(&'a str),
    Register(u64, &'a str, &'a str),
    Cancel,
    Stop { uncertain: bool },
    Expire,
}

impl AiSymbolicRun {
    /// Recompute on every authority check, including reads after reconstruction.
    /// The public run key never includes this digest or either secret handle.
    pub(super) fn fingerprint(&self) -> String {
        digest(
            json!([
                "lumiere:private-expense-request:v1",
                self.request_key,
                self.organization_id,
                self.company_id,
                self.owner_identity.to_hex().to_string(),
                self.run_id,
                self.program_version_id,
                self.manifest_sha_256,
                self.design_sha_256,
                self.proposal_id,
                self.parent_run_id,
                self.month,
                self.timezone,
                self.placement_generation,
                self.authorization_revision,
                self.privacy_revision,
                self.expires_at_unix,
                self.nonce,
                self.observation
            ])
            .to_string(),
        )
    }

    pub(super) fn verify_pins(&self, revisions: (u64, u64), now: i64) -> Result<(), String> {
        if self.request_sha_256 != self.fingerprint()
            || self.pending != self.live()
            || revisions != (self.authorization_revision, self.privacy_revision)
            || ((self.live() || self.state == "uncertain") && self.expires_at_unix <= now)
            || self.created_at.to_micros_since_unix_epoch() / 1_000_000 + LIFETIME_SECS
                != self.expires_at_unix
            || self.report_id.is_some() != (self.state == "completed")
            || self.artifact_sha_256.is_some() != (self.state == "completed")
            || (matches!(self.state.as_str(), "observed" | "completed")
                && !self.observation_sha_256.as_deref().is_some_and(hash))
        {
            return Err(DENIED.into());
        }
        Ok(())
    }

    pub(super) fn run_key(&self) -> String {
        public_run_key(&self.request_key)
    }

    pub(super) fn status(&self) -> Result<&'static str, String> {
        match self.state.as_str() {
            "reserved" | "confirmed" => Ok("pending"),
            "claimed" | "observed" => Ok("running"),
            "uncertain" | "failed" => Ok("failed"),
            "cancelled" => Ok("cancelled"),
            "completed" => Ok("completed"),
            _ => Err(DENIED.into()),
        }
    }

    pub(super) fn live(&self) -> bool {
        matches!(
            self.state.as_str(),
            "reserved" | "confirmed" | "claimed" | "observed"
        )
    }

    /// True means one write is due. Exact receipt replays are read-only.
    /// Claim is deliberately *not* replayable: success alone permits a source read.
    pub(super) fn transition(&mut self, command: Transition<'_>) -> Result<bool, String> {
        use Transition::*;
        let next = match (self.state.as_str(), command) {
            ("reserved", Confirm) => "confirmed",
            ("confirmed" | "claimed" | "observed" | "completed", Confirm) => return Ok(false),
            ("confirmed", Claim) => "claimed",
            ("claimed", Pin(source)) if hash(source) && self.observation_sha_256.is_none() => {
                self.observation_sha_256 = Some(source.into());
                "observed"
            }
            ("observed" | "completed", Pin(source))
                if self.observation_sha_256.as_deref() == Some(source) =>
            {
                return Ok(false)
            }
            // Unknown upload outcome can only be reconciled against the pinned source.
            ("observed" | "uncertain" | "completed", Register(report, source, artifact))
                if report != 0
                    && hash(source)
                    && hash(artifact)
                    && self.observation_sha_256.as_deref() == Some(source) =>
            {
                if self.state == "completed" {
                    return if self.report_id == Some(report)
                        && self.artifact_sha_256.as_deref() == Some(artifact)
                    {
                        Ok(false)
                    } else {
                        Err(DENIED.into())
                    };
                }
                self.report_id = Some(report);
                self.artifact_sha_256 = Some(artifact.into());
                "completed"
            }
            ("reserved" | "confirmed" | "claimed" | "observed", Cancel) => "cancelled",
            ("cancelled", Cancel) => return Ok(false),
            ("reserved" | "confirmed", Expire) => "cancelled",
            ("claimed" | "observed", Expire) => "uncertain",
            ("confirmed" | "claimed" | "observed", Stop { uncertain }) => {
                if uncertain {
                    "uncertain"
                } else {
                    "failed"
                }
            }
            ("uncertain", Stop { uncertain: true }) | ("failed", Stop { uncertain: false }) => {
                return Ok(false)
            }
            _ => return Err(DENIED.into()),
        };
        self.state = next.into();
        self.pending = self.live();
        Ok(true)
    }
}

pub(super) fn public_run_key(key: &str) -> String {
    format!("symbolic-{}", digest(format!("symbolic:run:v1:{key}")))
}
