//! Smart toasts: fresh requests only, batched, and silent for whatever was
//! already pending at startup or across a reconnect. A toast carries only
//! the agent, project and request type — never prompt text or commands.
use crate::Row;
use std::collections::HashSet;

pub struct Toast {
    pub title: String,
    pub body: String,
    pub target: String,
}

#[derive(Default)]
pub struct Notifier {
    seen: HashSet<String>,
    seeded: bool,
    batch: Vec<(String, String, i64)>,
    batch_at: i64,
    pub enabled: bool,
    pub sound: bool,
    pub last_target: Option<String>,
}

fn items(rows: &[Row]) -> Vec<(String, String, i64)> {
    let mut keys = HashSet::new();
    let mut out = Vec::new();
    for r in rows.iter().filter(|r| r.state == "review") {
        for q in &r.questions {
            let id = if !q.call.is_empty() {
                &q.call
            } else if let Some(form) = &q.form {
                form
            } else {
                &q.text
            };
            let key = format!("{}\u{0}{}\u{0}{}", r.agent, r.id, id);
            if !keys.insert(key.clone()) {
                continue;
            }
            let kind = q.review.unwrap_or(if q.permission.is_some() {
                "Permission"
            } else if q.form.is_some() {
                "Form"
            } else {
                "Question"
            });
            let line = [r.agent.clone(), r.project.clone(), kind.to_string()]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(" · ");
            out.push((key, line, q.since));
        }
    }
    out
}

impl Notifier {
    pub fn new() -> Self {
        Self {
            enabled: true,
            ..Default::default()
        }
    }

    pub fn update(&mut self, rows: &[Row], now: i64) -> Option<Toast> {
        let current = items(rows);
        let cur_keys: HashSet<String> = current.iter().map(|(k, _, _)| k.clone()).collect();
        if !self.seeded {
            self.seen = cur_keys;
            self.seeded = true;
            return None;
        }
        let fresh: Vec<_> = current
            .into_iter()
            .filter(|(k, _, _)| {
                !self.seen.contains(k) && !self.batch.iter().any(|(bk, _, _)| bk == k)
            })
            .collect();
        self.seen = cur_keys.clone();
        self.batch.retain(|(k, _, _)| cur_keys.contains(k));
        if !self.enabled {
            self.batch.clear();
            self.batch_at = 0;
            return None;
        }
        if self.batch.is_empty() && !fresh.is_empty() {
            self.batch_at = now;
        }
        self.batch.extend(fresh);
        if self.batch.is_empty() || now - self.batch_at < 1500 {
            return None;
        }
        self.batch.sort_by_key(|(_, _, since)| *since);
        let n = self.batch.len();
        let mut lines: Vec<String> = self
            .batch
            .iter()
            .take(3)
            .map(|(_, l, _)| l.clone())
            .collect();
        if n > 3 {
            lines.push(format!("+{} more", n - 3));
        }
        let target = self.batch[0].0.clone();
        self.last_target = Some(target.clone());
        self.batch.clear();
        self.batch_at = 0;
        Some(Toast {
            title: if n == 1 {
                "Perch: new request".into()
            } else {
                format!("Perch: {n} new requests")
            },
            body: lines.join("; "),
            target,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::questions::Question;

    fn row(id: &str, project: &str, call: &str, kind: &'static str) -> Row {
        Row {
            id: id.into(),
            agent: "Codex Desktop".into(),
            project: project.into(),
            state: "review".into(),
            questions: vec![Question::notice(
                call,
                Some(kind),
                "secret prompt text",
                100,
            )],
            ..Default::default()
        }
    }

    #[test]
    fn startup_is_silent_then_fresh_requests_batch_into_one_toast() {
        let mut n = Notifier::new();
        let existing = vec![row("a", "Perch", "c0", "Permission")];
        assert!(n.update(&existing, 0).is_none());
        assert!(n.update(&existing, 10_000).is_none());

        let mut rows = existing.clone();
        rows.push(row("b", "Other", "c1", "Permission"));
        rows.push(row("c", "Perch", "c2", "Plan"));
        assert!(n.update(&rows, 20_000).is_none());
        let toast = n.update(&rows, 21_600).expect("batched toast");
        assert_eq!(toast.title, "Perch: 2 new requests");
        assert!(toast.body.contains("Codex Desktop · Other · Permission"));
        assert!(toast.body.contains("Codex Desktop · Perch · Plan"));
        assert!(!toast.body.contains("secret"));
        assert_eq!(
            toast.target,
            toast
                .body
                .split(" · ")
                .next()
                .map(|_| "Codex Desktop\u{0}b\u{0}c1")
                .unwrap()
        );
        assert!(n.update(&rows, 30_000).is_none());
    }

    #[test]
    fn resolved_during_batching_cancels_and_quiet_drops_fresh() {
        let mut n = Notifier::new();
        assert!(n.update(&[], 0).is_none());
        let rows = vec![row("a", "Perch", "c1", "Permission")];
        assert!(n.update(&rows, 1000).is_none());
        assert!(n.update(&[], 3000).is_none());

        n.enabled = false;
        assert!(n.update(&rows, 4000).is_none());
        n.enabled = true;
        assert!(n.update(&rows, 9000).is_none());
    }
}
