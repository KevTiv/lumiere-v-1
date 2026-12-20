//! In-memory per-connection OAuth Bearer token cache.
//!
//! Guards are always dropped before any `.await` (no lock held across I/O).

use std::collections::HashMap;
use std::time::{Duration, Instant};

use tokio::sync::RwLock;

const EXPIRY_SKEW: Duration = Duration::from_secs(60);

#[derive(Clone)]
struct CachedToken {
    access_token: String,
    expires_at: Instant,
}

#[derive(Default)]
pub struct TokenCache {
    entries: RwLock<HashMap<String, CachedToken>>,
}

impl TokenCache {
    pub async fn get(&self, key: &str) -> Option<String> {
        let now = Instant::now();
        let guard = self.entries.read().await;
        guard
            .get(key)
            .filter(|entry| entry.expires_at > now)
            .map(|entry| entry.access_token.clone())
    }

    pub async fn put(&self, key: String, access_token: String, expires_in_secs: u64) {
        let ttl = Duration::from_secs(expires_in_secs).saturating_sub(EXPIRY_SKEW);
        if ttl.is_zero() {
            return;
        }
        let mut guard = self.entries.write().await;
        guard.insert(
            key,
            CachedToken {
                access_token,
                expires_at: Instant::now() + ttl,
            },
        );
    }

    pub async fn invalidate(&self, key: &str) {
        let mut guard = self.entries.write().await;
        guard.remove(key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn caches_and_invalidates_tokens() {
        let cache = TokenCache::default();
        assert!(cache.get("k1").await.is_none());
        cache.put("k1".into(), "tok-1".into(), 3600).await;
        assert_eq!(cache.get("k1").await.as_deref(), Some("tok-1"));
        cache.invalidate("k1").await;
        assert!(cache.get("k1").await.is_none());
        // Too-short TTL within skew window is not cached.
        cache.put("k2".into(), "tok-2".into(), 30).await;
        assert!(cache.get("k2").await.is_none());
    }
}
