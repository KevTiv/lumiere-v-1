/// Documents Module — File management and knowledge base
///
/// # Tables
/// | Table | Description |
/// |-------|-------------|
/// | **DocumentFolder** | Folder hierarchy for organizing documents |
/// | **Document** | File documents with versioning and access control |
/// | **DocumentVersion** | Immutable version snapshots |
/// | **KnowledgeArticleCategory** | Article categories |
/// | **KnowledgeArticle** | Wiki articles with hierarchy and permissions |
pub mod agreement_reminders;
pub mod commercial_agreements;
pub mod documents;
pub mod drive_sync;
pub mod esign;
mod folder_evidence;
mod folder_hierarchy;
mod folder_lifecycle;
pub mod folder_operations;
pub(crate) mod invoice_profile;
pub mod knowledge;
pub mod knowledge_guides;
pub mod legal_hold;
pub mod pack_locale;
pub(crate) mod payment_evidence;
pub mod presence;
pub mod regional;
pub mod templates;
mod version_recovery;

pub use documents::*;
pub use drive_sync::*;
pub use esign::*;
pub use folder_operations::*;
pub use knowledge::*;
pub use knowledge_guides::*;
pub use legal_hold::*;
pub use presence::*;
pub use regional::*;
pub use templates::*;
