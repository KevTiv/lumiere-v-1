//! Proposals & Tenders — collaborative drafts, versions, bid decisions, convert.
//!
//! # Tables
//! | Table | Description |
//! |-------|-------------|
//! | **Proposal** | Header (company, currency, status, commercial total, convert FKs) |
//! | **ProposalSection** | Draft sections with optimistic `revision` |
//! | **ProposalVersion** | Server-authored snapshots |
//! | **ProposalSourceDoc** | Source documents for AI analysis |
//! | **ProposalLineItem** | ERP products/services linked to sections |
//! | **ProposalPresence** | Real-time collaborative presence |
//! | **ProposalComment** | Threaded comments per section |
//! | **ProposalBidDecision** | Bid / no-bid decision with rationale |

mod conversions;
mod helpers;
mod integrations;
mod lifecycle;
mod params;
mod presence;
mod tables;
mod templates;
mod versions;

pub use conversions::*;
pub use integrations::*;
pub use lifecycle::*;
pub use params::*;
pub use presence::*;
pub use tables::*;
pub use templates::*;
pub use versions::*;

pub(crate) use helpers::load_proposal_scoped;
