//! Native-only request ownership. Page input never supplies its origin or tab.
use serde::Serialize;
use std::collections::HashMap;
use std::time::{Duration, Instant};
use tokio::sync::oneshot;
use url::Url;

const MAX_PENDING: usize = 64;
const LIFETIME: Duration = Duration::from_secs(60);
#[derive(Clone)]
struct Document {
    generation: u64,
    url: String,
    nonce: String,
}
struct Pending {
    tab: String,
    generation: u64,
    url: String,
    origin: String,
    payload: serde_json::Value,
    claimed: bool,
    committed: bool,
    expires: Instant,
    reply: oneshot::Sender<serde_json::Value>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Claimed {
    pub origin: String,
    pub tab: String,
    pub payload: serde_json::Value,
}
#[derive(Default)]
pub struct RequestBook {
    documents: HashMap<String, Document>,
    pending: HashMap<u64, Pending>,
    generation: u64,
    next: u64,
}
impl RequestBook {
    /// Policy callbacks lack frame identity. Cancel old uncommitted requests,
    /// but leave the top-document nonce intact until its actual commit event.
    pub fn cancel_pending(&mut self, tab: &str) -> Vec<u64> {
        let ids = self
            .pending
            .iter()
            .filter_map(|(id, p)| (p.tab == tab && !p.committed).then_some(*id))
            .collect();
        self.pending.retain(|_, p| p.tab != tab || p.committed);
        ids
    }
    pub fn invalidate(&mut self, tab: &str) -> Vec<u64> {
        self.documents.remove(tab);
        let ids = self
            .pending
            .iter()
            .filter_map(|(id, p)| (p.tab == tab && !p.committed).then_some(*id))
            .collect();
        self.pending.retain(|_, p| p.tab != tab);
        ids
    }
    pub fn clear(&mut self) {
        self.documents.clear();
        self.pending.clear();
    }
    pub fn install(&mut self, tab: &str, url: &str, nonce: String) -> Result<(), &'static str> {
        let parsed = Url::parse(url).map_err(|_| "document URL")?;
        if parsed.scheme() != "https"
            || parsed.host_str().is_none()
            || !parsed.username().is_empty()
            || parsed.password().is_some()
        {
            return Err("document URL");
        }
        self.invalidate(tab);
        self.generation = self
            .generation
            .checked_add(1)
            .ok_or("document generation")?;
        self.documents.insert(
            tab.to_owned(),
            Document {
                generation: self.generation,
                url: url.to_owned(),
                nonce,
            },
        );
        Ok(())
    }
    pub fn enqueue(
        &mut self,
        tab: &str,
        url: &str,
        nonce: &str,
        payload: serde_json::Value,
    ) -> Result<(u64, oneshot::Receiver<serde_json::Value>), &'static str> {
        let document = self.documents.get_mut(tab).ok_or("document unavailable")?;
        // WebView supplies the URL. A live document may update its route via
        // history or a fragment without receiving a new document nonce.
        let actual = Url::parse(url).map_err(|_| "document URL")?;
        let installed = Url::parse(&document.url).map_err(|_| "document URL")?;
        if nonce.len() != 64
            || document.nonce != nonce
            || actual.scheme() != "https"
            || actual.origin() != installed.origin()
            || !actual.username().is_empty()
            || actual.password().is_some()
        {
            return Err("document binding");
        }
        if self.next >= 9_007_199_254_740_991
            || self.pending.len() >= MAX_PENDING
            || serde_json::to_vec(&payload).map_err(|_| "payload")?.len() > 65536
        {
            return Err("request bound");
        }
        let origin = actual.origin().ascii_serialization();
        // Older pending requests still require their own exact URL.
        document.url = url.to_owned();
        self.next = self.next.checked_add(1).ok_or("request sequence")?;
        let id = self.next;
        let (reply, rx) = oneshot::channel();
        self.pending.insert(
            id,
            Pending {
                tab: tab.to_owned(),
                generation: document.generation,
                url: url.to_owned(),
                origin,
                payload,
                claimed: false,
                committed: false,
                expires: Instant::now() + LIFETIME,
                reply,
            },
        );
        Ok((id, rx))
    }
    pub fn claim(&mut self, id: u64) -> Result<Claimed, &'static str> {
        let p = self.pending.get_mut(&id).ok_or("request unavailable")?;
        if p.claimed || p.expires <= Instant::now() {
            return Err("request claimed or expired");
        }
        p.claimed = true;
        Ok(Claimed {
            origin: p.origin.clone(),
            tab: p.tab.clone(),
            payload: p.payload.clone(),
        })
    }
    pub fn claim_current(&mut self, id: u64, url: &str) -> Result<Claimed, &'static str> {
        let p = self.pending.get(&id).ok_or("request unavailable")?;
        let d = self.documents.get(&p.tab).ok_or("document unavailable")?;
        if p.expires <= Instant::now()
            || p.url != url
            || d.url != url
            || p.generation != d.generation
        {
            return Err("document binding");
        }
        self.claim(id)
    }
    /// The mutex holding this book linearizes effect permission with navigation.
    pub fn commit_current(&mut self, id: u64, url: &str) -> Result<(), &'static str> {
        let p = self.pending.get_mut(&id).ok_or("request unavailable")?;
        let d = self.documents.get(&p.tab).ok_or("document unavailable")?;
        if p.expires <= Instant::now()
            || !p.claimed
            || p.committed
            || p.url != url
            || d.url != url
            || p.generation != d.generation
        {
            return Err("effect binding");
        }
        p.committed = true;
        Ok(())
    }
    pub fn respond(
        &mut self,
        id: u64,
        url: &str,
        value: serde_json::Value,
    ) -> Result<(), &'static str> {
        if serde_json::to_vec(&value).map_err(|_| "response")?.len() > 65536 {
            return Err("response bound");
        }
        let p = self.pending.remove(&id).ok_or("request unavailable")?;
        let d = self.documents.get(&p.tab).ok_or("document unavailable")?;
        if p.expires <= Instant::now()
            || !p.claimed
            || p.url != url
            || d.url != url
            || d.generation != p.generation
        {
            return Err("document binding");
        }
        p.reply.send(value).map_err(|_| "request expired")
    }
    pub fn target(&mut self, id: u64) -> Option<String> {
        self.pending.get(&id).map(|p| p.tab.clone())
    }
    pub fn cancel(&mut self, id: u64) -> bool {
        self.pending.remove(&id).is_some_and(|p| !p.committed)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn frame_agnostic_policy_cancels_old_requests_without_retiring_top_document() {
        let mut b = RequestBook::default();
        let url = "https://example.test/";
        let nonce = "a".repeat(64);
        b.install("t", url, nonce.clone()).unwrap();
        let (old, _rx) = b.enqueue("t", url, &nonce, serde_json::json!({})).unwrap();
        b.claim_current(old, url).unwrap();
        assert_eq!(b.cancel_pending("t"), vec![old]);
        assert!(b.commit_current(old, url).is_err());
        let (fresh, _rx) = b.enqueue("t", url, &nonce, serde_json::json!({})).unwrap();
        b.claim_current(fresh, url).unwrap();
        b.commit_current(fresh, url).unwrap();
        b.invalidate("t");
        assert!(b.respond(fresh, url, serde_json::json!({})).is_err());
        assert!(b.enqueue("t", url, &nonce, serde_json::json!({})).is_err());
    }
    #[test]
    fn stale_eval_nonce_never_authenticates_a_replaced_document() {
        let mut book = RequestBook::default();
        let url = "https://example.test/";
        let old = "a".repeat(64);
        let fresh = "b".repeat(64);
        book.install("t", url, old.clone()).unwrap();
        book.invalidate("t");
        book.install("t", url, fresh.clone()).unwrap();
        assert!(book.enqueue("t", url, &old, serde_json::json!({})).is_err());
        assert!(book
            .enqueue("t", url, &fresh, serde_json::json!({}))
            .is_ok());
    }
    #[test]
    fn nonce_claim_and_late_reply_fail_closed() {
        let mut b = RequestBook::default();
        let url = "https://example.test/a";
        b.install("tab-1", url, "n".repeat(64)).unwrap();
        assert!(b
            .enqueue("tab-1", url, "wrong", serde_json::json!({}))
            .is_err());
        let (id, _) = b
            .enqueue(
                "tab-1",
                url,
                &"n".repeat(64),
                serde_json::json!({"origin":"forged"}),
            )
            .unwrap();
        let p = b.claim(id).unwrap();
        assert_eq!(p.origin, "https://example.test");
        assert_eq!(p.tab, "tab-1");
        assert!(b.claim(id).is_err());
        let _ = b.invalidate("tab-1");
        assert!(b.respond(id, url, serde_json::json!({})).is_err());
    }
    #[test]
    fn same_document_route_change_allows_only_fresh_requests_with_the_live_nonce() {
        let mut book = RequestBook::default();
        let initial = "https://example.test/";
        let route = "https://example.test/checkout?step=2#review";
        let nonce = "a".repeat(64);
        book.install("t", initial, nonce.clone()).unwrap();
        let (old, _rx) = book
            .enqueue("t", initial, &nonce, serde_json::json!({}))
            .unwrap();
        book.claim_current(old, initial).unwrap();
        for other in [
            "https://other.test/",
            "https://example.test:444/",
            "https://a@example.test/",
        ] {
            assert!(book
                .enqueue("t", other, &nonce, serde_json::json!({}))
                .is_err());
        }
        let (next, _rx) = book
            .enqueue("t", route, &nonce, serde_json::json!({}))
            .unwrap();
        assert!(book.commit_current(old, route).is_err());
        assert_eq!(
            book.claim_current(next, route).unwrap().origin,
            "https://example.test"
        );
        book.commit_current(next, route).unwrap();
        book.respond(next, route, serde_json::json!({})).unwrap();
    }
    #[test]
    fn reload_and_url_changes_retire_old_generation() {
        let mut b = RequestBook::default();
        let u = "https://example.test/";
        b.install("t", u, "a".repeat(64)).unwrap();
        let (id, _) = b
            .enqueue("t", u, &"a".repeat(64), serde_json::json!({}))
            .unwrap();
        b.claim(id).unwrap();
        b.install("t", u, "b".repeat(64)).unwrap();
        assert!(b.respond(id, u, serde_json::json!({})).is_err());
        assert!(b
            .enqueue("t", u, &"a".repeat(64), serde_json::json!({}))
            .is_err());
        assert!(b
            .enqueue(
                "t",
                "https://other.test/",
                &"b".repeat(64),
                serde_json::json!({})
            )
            .is_err());
    }
    #[test]
    fn claim_checks_actual_url_and_reply_is_one_shot() {
        let mut b = RequestBook::default();
        let u = "https://example.test/";
        let nonce = "a".repeat(64);
        b.install("t", u, nonce.clone()).unwrap();
        let (id, mut rx) = b.enqueue("t", u, &nonce, serde_json::json!({})).unwrap();
        assert!(b.claim_current(id, "https://other.test/").is_err());
        assert!(b.claim_current(id, u).is_ok());
        b.respond(id, u, serde_json::json!({"ok":true})).unwrap();
        assert!(rx.try_recv().unwrap()["ok"].as_bool().unwrap());
        assert!(b.respond(id, u, serde_json::json!({})).is_err());
    }
    #[test]
    fn expiry_and_capacity_fail_closed() {
        let mut b = RequestBook::default();
        let u = "https://example.test/";
        let nonce = "a".repeat(64);
        b.install("t", u, nonce.clone()).unwrap();
        for _ in 0..MAX_PENDING {
            b.enqueue("t", u, &nonce, serde_json::json!({})).unwrap();
        }
        assert!(b.enqueue("t", u, &nonce, serde_json::json!({})).is_err());
        for item in b.pending.values_mut() {
            item.expires = Instant::now() - Duration::from_secs(1);
        }
        let id = *b.pending.keys().next().unwrap();
        assert!(b.claim_current(id, u).is_err());
        assert!(b.cancel(id));
        assert!(b.enqueue("t", u, &nonce, serde_json::json!({})).is_ok());
    }
    #[test]
    fn navigation_and_one_shot_commit_linearize() {
        let mut b = RequestBook::default();
        let u = "https://example.test/";
        let n = "a".repeat(64);
        b.install("t", u, n.clone()).unwrap();
        let (id, _rx) = b.enqueue("t", u, &n, serde_json::json!({})).unwrap();
        b.claim_current(id, u).unwrap();
        assert_eq!(b.invalidate("t"), vec![id]);
        assert!(b.commit_current(id, u).is_err());
        b.install("t", u, n.clone()).unwrap();
        let (id, _rx) = b.enqueue("t", u, &n, serde_json::json!({})).unwrap();
        b.claim_current(id, u).unwrap();
        b.commit_current(id, u).unwrap();
        assert!(b.commit_current(id, u).is_err());
        assert!(b.invalidate("t").is_empty());
        assert!(b.respond(id, u, serde_json::json!({})).is_err());
    }
}
