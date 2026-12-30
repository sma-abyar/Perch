use serde_json::Value;

#[derive(Default, Clone, serde::Serialize)]
pub(crate) struct Question {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(crate) call: String,
    #[serde(skip)]
    approval_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) form: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    multiple: Option<[usize; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) permission: Option<String>,
    // A review may be read-only. Only permission/form IDs enable a local reply.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) review: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) revision: Option<u64>,
    #[serde(skip)]
    pub(crate) source: Option<Value>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(crate) description: String,
    // Registration time (ms) when the source reported it; 0 means Perch
    // only observed the request locally, so waits are shown as a minimum.
    pub(crate) since: i64,
    #[serde(skip)]
    index: usize,
    #[serde(skip)]
    asynchronous: bool,
    pub(crate) text: String,
    options: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    hints: Vec<String>,
}

impl Question {
    pub(crate) fn notice(call: &str, review: Option<&'static str>, text: &str, since: i64) -> Self {
        Self {
            call: call.into(),
            review,
            text: text.into(),
            since,
            ..Default::default()
        }
    }
}

fn label(v: &Value) -> Option<String> {
    v.as_str()
        .or_else(|| {
            ["question", "label", "title", "header", "name"]
                .iter()
                .find_map(|k| v[*k].as_str())
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(1500).collect())
}

fn item_time(item: &Value) -> i64 {
    item["time"]["created"]
        .as_i64()
        .or_else(|| item["createdAt"].as_i64())
        .or_else(|| item["created"].as_i64())
        .filter(|at| *at > 0)
        .unwrap_or(0)
}

fn add(list: &mut Vec<Question>, call: &str, data: &Value, asynchronous: bool, since: i64) {
    if call.is_empty() || list.iter().any(|q| q.call == call) {
        return;
    }
    let items = data["questions"]
        .as_array()
        .or_else(|| data["fields"].as_array());
    let fallback = [data.clone()];
    let entries = items
        .filter(|a| !a.is_empty())
        .map_or(&fallback[..], Vec::as_slice);
    for (index, item) in entries.iter().take(32).enumerate() {
        let text = label(item)
            .or_else(|| label(data))
            .unwrap_or_else(|| "Input requested".into());
        let (options, mut hints): (Vec<_>, Vec<_>) = item["options"]
            .as_array()
            .into_iter()
            .flatten()
            .take(40)
            .filter_map(|o| {
                let hint = o["description"]
                    .as_str()
                    .unwrap_or_default()
                    .chars()
                    .take(500)
                    .collect::<String>();
                Some((label(o)?, hint))
            })
            .unzip();
        if hints.iter().all(String::is_empty) {
            hints.clear();
        }
        list.push(Question {
            call: call.into(),
            description: item["description"]
                .as_str()
                .unwrap_or_default()
                .chars()
                .take(1500)
                .collect(),
            index,
            asynchronous,
            since,
            text,
            options,
            hints,
            ..Default::default()
        });
    }
}

pub(crate) fn forms(data: &Value) -> Vec<Question> {
    let mut list = vec![];
    for item in data["data"].as_array().into_iter().flatten() {
        if let Some(id) = item["id"].as_str() {
            let before = list.len();
            add(&mut list, id, item, false, item_time(item));
            if let Some(fields) = choice_fields(item) {
                if list.len() - before != fields.len() {
                    continue;
                }
                for (q, field) in list[before..].iter_mut().zip(fields) {
                    if field["type"] == "boolean" {
                        q.options = vec!["Yes".into(), "No".into()];
                    }
                    if field["type"] == "multiselect" {
                        q.multiple = Some(bounds(field));
                    }
                    q.form = Some(id.into());
                }
                list[before].source = Some(item.clone());
            }
        }
    }
    list
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

pub(crate) fn permission(item: &Value) -> Option<Question> {
    let id = item["id"].as_str()?;
    let action = item["action"].as_str().unwrap_or_default();
    let resources = item["resources"]
        .as_array()
        .and_then(|a| a.iter().map(Value::as_str).collect::<Option<Vec<_>>>());
    let message = item["message"].as_str().unwrap_or_default();
    let description = resources
        .as_deref()
        .unwrap_or_default()
        .iter()
        .copied()
        .chain([message])
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    let actionable = resources.is_some()
        && valid_id(id)
        && !action.trim().is_empty()
        && !description.trim().is_empty();
    Some(Question {
        call: id.to_owned(),
        review: Some("Permission"),
        permission: actionable.then(|| id.to_owned()),
        source: actionable.then(|| item.clone()),
        text: if action.trim().is_empty() {
            "Review permission in OpenCode".into()
        } else {
            format!("Allow {}?", action.replace('_', " "))
        },
        description,
        since: item_time(item),
        options: if actionable {
            vec!["Allow once".into(), "Deny".into()]
        } else {
            vec![]
        },
        ..Default::default()
    })
}

pub(crate) fn decision(item: &Value, index: usize) -> Option<Value> {
    permission(item)?.permission?;
    let decision = match index {
        0 => "once",
        1 => "reject",
        _ => return None,
    };
    Some(serde_json::json!({"decision":decision}))
}

fn bounds(field: &Value) -> [usize; 2] {
    [
        field["minItems"].as_u64().unwrap_or(1) as usize,
        field["maxItems"].as_u64().unwrap_or(40) as usize,
    ]
}

// Send one complete answer per form. Values always come from the verified schema.
fn choice_fields(form: &Value) -> Option<&Vec<Value>> {
    if !valid_id(form["id"].as_str()?) || !form["questions"].is_null() {
        return None;
    }
    let fields = form["fields"].as_array()?;
    if fields.is_empty() || fields.len() > 32 {
        return None;
    }
    let mut keys = std::collections::HashSet::new();
    for f in fields {
        let key = f["key"].as_str()?;
        if key.is_empty() || !keys.insert(key) || f["hidden"] == true || !f["when"].is_null() {
            return None;
        }
        if f["type"] == "boolean" {
            continue;
        }
        if !matches!(f["type"].as_str(), Some("string" | "multiselect")) {
            return None;
        }
        let options = f["options"].as_array()?;
        let [min, max] = bounds(f);
        if min > options.len()
            || max < min
            || options.is_empty()
            || options.len() > 40
            || options.iter().any(|o| {
                o["label"]
                    .as_str()
                    .is_none_or(|s| s.trim().is_empty() || s.chars().count() > 1500)
                    || !o["value"].is_string()
            })
        {
            return None;
        }
    }
    Some(fields)
}

pub(crate) fn answers(form: &Value, picks: &[Vec<usize>]) -> Option<Value> {
    let fields = choice_fields(form)?;
    if fields.len() != picks.len() {
        return None;
    }
    let mut answer = serde_json::Map::new();
    for (field, indices) in fields.iter().zip(picks) {
        let key = field["key"].as_str()?;
        let value = match field["type"].as_str()? {
            "boolean" => match indices.as_slice() {
                [0] => Value::Bool(true),
                [1] => Value::Bool(false),
                _ => return None,
            },
            "string" if indices.len() == 1 => {
                Value::String(field["options"][indices[0]]["value"].as_str()?.to_string())
            }
            "multiselect" => {
                let [min, max] = bounds(field);
                let mut seen = std::collections::HashSet::new();
                if !(min..=max).contains(&indices.len()) || !indices.iter().all(|i| seen.insert(i))
                {
                    return None;
                }
                Value::Array(
                    indices
                        .iter()
                        .map(|&i| field["options"][i].get("value").cloned())
                        .collect::<Option<Vec<_>>>()?,
                )
            }
            _ => return None,
        };
        answer.insert(key.into(), value);
    }
    Some(serde_json::json!({"answer":answer}))
}

fn review(
    list: &mut Vec<Question>,
    id: &str,
    kind: &'static str,
    text: &str,
    reason: &Value,
    since: i64,
) {
    if !id.is_empty() && !list.iter().any(|q| q.call == id) {
        list.push(Question {
            call: id.into(),
            review: Some(kind),
            since,
            text: text.into(),
            description: reason
                .as_str()
                .unwrap_or_default()
                .chars()
                .take(1500)
                .collect(),
            ..Default::default()
        });
    }
}

fn finish(list: &mut Vec<Question>, id: &Value, receipt: bool) {
    if let Some(id) = id.as_str() {
        list.retain(|q| {
            (q.call != id && q.approval_id.as_deref() != Some(id)) || (receipt && q.asynchronous)
        })
    }
}

fn reply(list: &mut Vec<Question>, text: &str) {
    let Some(body) = text
        .trim()
        .strip_prefix("<send_user_message_question_reply>")
        .and_then(|s| s.strip_suffix("</send_user_message_question_reply>"))
    else {
        return;
    };
    let Ok(answers) = serde_json::from_str::<Vec<Value>>(body) else {
        return;
    };
    for a in answers {
        let Some(key) = a["questionItemId"]
            .as_str()
            .and_then(|s| serde_json::from_str::<Value>(s).ok())
        else {
            continue;
        };
        if key[0] == "request_user_input_async" {
            list.retain(|q| !q.asynchronous || key[1] != q.call || key[2] != q.index);
        }
    }
}

fn check_source(list: &mut Vec<Question>, since: i64) {
    if !list.iter().any(|q| q.review == Some("Check")) {
        list.push(Question::notice(
            "",
            Some("Check"),
            "Check Codex for a pending request",
            since,
        ));
    }
}

pub(crate) fn observe(list: &mut Vec<Question>, v: &Value, claude: bool) {
    observe_at(list, v, claude, 0);
}

pub(crate) fn observe_at(list: &mut Vec<Question>, v: &Value, claude: bool, at: i64) {
    let p = &v["payload"];
    if claude {
        let parts = v["message"]["content"].as_array();
        if v["type"] == "system" && v["subtype"] == "turn_duration"
            || v["isApiErrorMessage"] == true
        {
            list.clear();
        }
        for part in parts.into_iter().flatten() {
            match part["type"].as_str() {
                Some("tool_use") if part["name"] == "AskUserQuestion" => {
                    if let Some(id) = part["id"].as_str() {
                        add(list, id, &part["input"], false, at)
                    }
                }
                Some("tool_use") if part["name"] == "ExitPlanMode" => {
                    if let Some(id) = part["id"].as_str() {
                        review(
                            list,
                            id,
                            "Plan",
                            "Review plan in Claude Code",
                            &Value::Null,
                            at,
                        )
                    }
                }
                Some("tool_result") => finish(list, &part["tool_use_id"], false),
                _ => (),
            }
        }
        return;
    }
    match (v["type"].as_str(), p["type"].as_str()) {
        (Some("event_msg"), Some("turn_aborted" | "task_complete" | "task_started")) => {
            list.clear()
        }
        (
            Some("event_msg"),
            Some("exec_approval_request" | "apply_patch_approval_request" | "request_permissions"),
        ) => {
            let Some(id) = p["call_id"]
                .as_str()
                .filter(|s| !s.is_empty())
                .or_else(|| p["approval_id"].as_str())
                .filter(|s| !s.is_empty())
            else {
                check_source(list, at);
                return;
            };
            let text = match p["type"].as_str() {
                Some("exec_approval_request") => "Review command in Codex",
                Some("apply_patch_approval_request") => "Review file changes in Codex",
                _ => "Review permissions in Codex",
            };
            review(list, id, "Permission", text, &p["reason"], at);
            if let Some(alias) = p["approval_id"].as_str() {
                if let Some(q) = list.iter_mut().find(|q| q.call == id) {
                    q.approval_id = Some(alias.into());
                }
            }
        }
        (
            Some("event_msg"),
            Some(
                "exec_command_begin"
                | "exec_command_end"
                | "patch_apply_begin"
                | "patch_apply_end"
                | "exec_approval_response"
                | "apply_patch_approval_response",
            ),
        ) => {
            finish(list, &p["call_id"], false);
            finish(list, &p["approval_id"], false);
        }
        (Some("event_msg"), Some("request_user_input")) => {
            if let Some(id) = p["call_id"].as_str().filter(|s| !s.is_empty()) {
                add(list, id, p, false, at);
            } else {
                check_source(list, at);
            }
        }
        (
            Some("event_msg"),
            Some(
                "user_input_response"
                | "request_user_input_response"
                | "request_permissions_response",
            ),
        ) => finish(list, &p["call_id"], false),
        (Some("response_item"), Some("function_call" | "custom_tool_call"))
            if matches!(
                p["name"].as_str(),
                Some("request_user_input" | "request_user_input_async" | "request_permissions")
            ) =>
        {
            let raw = if p["arguments"].is_null() {
                &p["input"]
            } else {
                &p["arguments"]
            };
            let parsed = raw
                .as_str()
                .and_then(|s| serde_json::from_str::<Value>(s).ok());
            if let Some(id) = p["call_id"].as_str() {
                if p["name"] == "request_permissions" {
                    review(
                        list,
                        id,
                        "Permission",
                        "Review permissions in Codex",
                        &parsed.as_ref().unwrap_or(raw)["reason"],
                        at,
                    );
                    return;
                }
                add(
                    list,
                    id,
                    parsed.as_ref().unwrap_or(raw),
                    p["name"] == "request_user_input_async",
                    at,
                )
            }
        }
        (Some("response_item"), Some("function_call_output" | "custom_tool_call_output"))
            if !list.is_empty() =>
        {
            let output = &p["output"];
            let receipt = output["accepted"] == true
                || output
                    .as_str()
                    .filter(|s| s.len() < 1024)
                    .and_then(|s| serde_json::from_str::<Value>(s).ok())
                    .is_some_and(|o| o["accepted"] == true);
            finish(list, &p["call_id"], receipt)
        }
        (Some("response_item"), Some("message")) if p["role"] == "user" && !list.is_empty() => {
            for part in p["content"].as_array().into_iter().flatten() {
                if let Some(text) = part["text"].as_str() {
                    reply(list, text)
                }
            }
        }
        _ => (),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn async_receipt_is_not_an_answer() {
        let mut q = vec![];
        observe(
            &mut q,
            &json!({"type":"response_item","payload":{"type":"function_call","name":"request_user_input_async","call_id":"a","arguments":r#"{"questions":[{"title":"First?"},{"title":"Second?","options":["Yes","No"]}]}"#}}),
            false,
        );
        observe(
            &mut q,
            &json!({"type":"response_item","payload":{"type":"function_call_output","call_id":"a","output":"{\"accepted\":true}"}}),
            false,
        );
        assert_eq!(q.len(), 2);
        reply(
            &mut q,
            r#"<send_user_message_question_reply>[{"questionItemId":"[\"request_user_input_async\",\"a\",0]"}]</send_user_message_question_reply>"#,
        );
        assert_eq!(q.len(), 1);
        assert_eq!(q[0].text, "Second?");
        assert_eq!(q[0].options, ["Yes", "No"]);
        observe(
            &mut q,
            &json!({"type":"event_msg","payload":{"type":"turn_aborted"}}),
            false,
        );
        assert!(q.is_empty())
    }
    #[test]
    fn claude_uses_matching_tool_result() {
        let mut q = vec![];
        observe(
            &mut q,
            &json!({"message":{"content":[{"type":"tool_use","name":"AskUserQuestion","id":"a","input":{"questions":[{"question":"Pick","options":[{"label":"Option"}]}]}}]}}),
            true,
        );
        for id in ["b", "a"] {
            assert_eq!(q[0].options, ["Option"]);
            observe(
                &mut q,
                &json!({"message":{"content":[{"type":"tool_result","tool_use_id":id}]}}),
                true,
            );
        }
        assert!(q.is_empty())
    }
    #[test]
    fn choice_uses_provider_value_and_rejects_incomplete_forms() {
        let mut form = json!({"id":"frm_x","sessionID":"ses_a","fields":[{"key":"pick","title":"انتخاب","type":"string","options":[{"label":"بله","value":"yes_value"},{"label":"نه","value":"no_value"}]}]});
        let q = forms(&json!({"data":[form]}));
        assert_eq!(q[0].form.as_deref(), Some("frm_x"));
        assert!(!serde_json::to_string(&q).unwrap().contains("yes_value"));
        assert_eq!(
            answers(&form, &[vec![1]]),
            Some(json!({"answer":{"pick":"no_value"}}))
        );
        assert!(answers(&form, &[vec![2]]).is_none());
        form["fields"][0]["type"] = json!("multiselect");
        assert_eq!(
            answers(&form, &[vec![0, 1]]),
            Some(json!({"answer":{"pick":["yes_value","no_value"]}}))
        );
        form["fields"][0]["type"] = json!("string");
        form["fields"]
            .as_array_mut()
            .unwrap()
            .push(json!({"type":"string","key":"other"}));
        assert!(answers(&form, &[vec![0]]).is_none());
    }
    #[test]
    fn opencode_permission_decisions_are_single_use() {
        for action in ["external_directory", "bash", "edit", "other_tool"] {
            let item = json!({"action":action,"id":"perm_1","sessionID":"ses_test","resources":["example"],"metadata":{"input":{"secret":"never show"}}});
            let q = permission(&item).unwrap();
            assert_eq!(q.options, ["Allow once", "Deny"]);
            assert_eq!(q.description, "example");
            assert!(!serde_json::to_string(&q).unwrap().contains("never show"));
            assert_eq!(decision(&item, 0), Some(json!({"decision":"once"})));
            assert_eq!(decision(&item, 1), Some(json!({"decision":"reject"})));
            assert!(decision(&item, 2).is_none());
        }
        assert!(decision(&json!({"action":"write","id":"x","resources":[]}), 0).is_none());
    }
    #[test]
    fn grouped_choices_require_every_field_and_valid_indices() {
        let form = json!({"id":"frm_abc","fields":[{"key":"proceed","type":"boolean"},{"key":"targets","type":"multiselect","minItems":1,"maxItems":2,"options":[{"label":"A","value":"a"},{"label":"B","value":"b"}]}]});
        assert_eq!(
            answers(&form, &[vec![1], vec![0, 1]]),
            Some(json!({"answer":{"proceed":false,"targets":["a","b"]}}))
        );
        for bad in [vec![], vec![1, 1], vec![7]] {
            assert!(answers(&form, &[vec![0], bad]).is_none());
        }
        assert!(answers(&form, &[vec![0]]).is_none());
        let q = forms(&json!({"data":[form]}));
        assert_eq!(q.len(), 2);
        assert_eq!(q[0].options, ["Yes", "No"]);
        assert_eq!(q[1].multiple, Some([1, 2]));
    }
    #[test]
    fn unidentified_review_does_not_follow_an_unrelated_command() {
        let mut list = vec![];
        for v in [
            json!({"type":"exec_approval_request"}),
            json!({"type":"exec_command_begin","call_id":"another"}),
            json!({"type":"exec_command_end","call_id":"another"}),
        ] {
            observe(&mut list, &json!({"type":"event_msg","payload":v}), false);
            assert_eq!(list.len(), 1);
            assert_eq!(list[0].review, Some("Check"));
        }
        observe(
            &mut list,
            &json!({"type":"event_msg","payload":{"type":"turn_aborted"}}),
            false,
        );
        assert!(list.is_empty());
    }
    #[test]
    fn waiting_time_keeps_first_registration_and_ignores_replays() {
        let mut list = vec![];
        let ev = json!({"type":"event_msg","payload":{"type":"exec_approval_request","call_id":"c1","reason":"why"}});
        observe_at(&mut list, &ev, false, 1000);
        observe_at(&mut list, &ev, false, 9000);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].since, 1000);
    }
    #[test]
    fn codex_approval_waits_for_matching_tool() {
        let mut list = vec![];
        for (kind, id, remaining) in [
            ("exec_approval_request", "a", 1),
            ("exec_command_begin", "b", 1),
            ("exec_command_begin", "a", 0),
        ] {
            observe(
                &mut list,
                &json!({"type":"event_msg","payload":{"type":kind,"call_id":id}}),
                false,
            );
            assert_eq!(list.len(), remaining);
        }
    }
    #[test]
    fn plan_review_keeps_private_plan_out_of_widget_and_ends_on_result() {
        let mut list = vec![];
        let event = json!({"type":"assistant","message":{"content":[
            {"type":"tool_use","name":"ExitPlanMode","id":"plan","input":{"plan":"private"}},
            {"type":"tool_use","name":"AskUserQuestion","id":"q","input":{"questions":[{"question":"Where?","options":[{"label":"Here","description":"Current project"}]}]}}
        ]}});
        observe(&mut list, &event, true);
        observe(&mut list, &event, true);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].review, Some("Plan"));
        assert!(!serde_json::to_string(&list).unwrap().contains("private"));
        observe(
            &mut list,
            &json!({"message":{"content":[{"type":"tool_result","tool_use_id":"plan","is_error":true}]}}),
            true,
        );
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].hints, ["Current project"]);
        observe(
            &mut list,
            &json!({"type":"system","subtype":"turn_duration"}),
            true,
        );
        assert!(list.is_empty());
    }

    #[test]
    fn codex_permissions_resolve_by_approval_or_tool_id_without_dismissing_questions() {
        let mut list = vec![];
        observe(
            &mut list,
            &json!({"type":"event_msg","payload":{"type":"request_user_input","call_id":"q","questions":[{"question":"Pick?"}]}}),
            false,
        );
        for ty in ["exec_approval_request", "apply_patch_approval_request"] {
            observe(
                &mut list,
                &json!({"type":"event_msg","payload":{"type":ty,"call_id":"c","approval_id":"a","command":["private"]}}),
                false,
            );
            assert_eq!(list[1].review, Some("Permission"));
            assert!(!serde_json::to_string(&list).unwrap().contains("private"));
            observe(
                &mut list,
                &json!({"type":"event_msg","payload":{"type":ty.replace("request","response"),"approval_id":"a"}}),
                false,
            );
            assert_eq!(list.len(), 1);
        }
        observe(
            &mut list,
            &json!({"type":"response_item","payload":{"type":"function_call","call_id":"tool","name":"request_permissions","arguments":{"reason":"Use network"}}}),
            false,
        );
        assert_eq!(list[1].description, "Use network");
        observe(
            &mut list,
            &json!({"type":"response_item","payload":{"type":"function_call_output","call_id":"tool"}}),
            false,
        );
        assert_eq!(list.len(), 1);
        observe(
            &mut list,
            &json!({"type":"event_msg","payload":{"type":"request_user_input_response","call_id":"q"}}),
            false,
        );
        assert!(list.is_empty());
    }

    #[test]
    fn unrecognized_permission_is_visible_but_not_actionable() {
        let item = json!({"id":"p","action":"write","resources":[null],"message":"See app"});
        let q = permission(&item).unwrap();
        assert_eq!(q.review, Some("Permission"));
        assert!(q.permission.is_none() && q.source.is_none());
        assert!(decision(&item, 0).is_none());
    }

    #[test]
    fn opencode_fields() {
        let q = forms(&json!({"data":[{"id":"f","title":"Form","fields":[{"label":"Choice?"}]}]}));
        assert_eq!(q[0].text, "Choice?");
    }
}

#[cfg(test)]
#[test]
#[ignore = "requires PERCH_CLAUDE_TRANSCRIPT with a Claude question or plan and its result"]
fn replay_claude_requests() {
    use std::io::BufRead;
    let file = std::fs::File::open(std::env::var_os("PERCH_CLAUDE_TRANSCRIPT").unwrap()).unwrap();
    let mut list = vec![];
    let mut completed = 0;
    for line in std::io::BufReader::new(file).lines().map_while(Result::ok) {
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let before = list.len();
        observe(&mut list, &v, true);
        if list.len() < before && v["type"] == "user" {
            completed += before - list.len();
        }
    }
    assert!(completed > 0);
    println!("Claude requests resolved by matching tool results: {completed}");
}

#[cfg(test)]
#[test]
#[ignore = "requires PERCH_REPLAY with a local Codex rollout containing a completed async question"]
fn replay_async_question() {
    use std::io::BufRead;
    let file = std::fs::File::open(std::env::var_os("PERCH_REPLAY").unwrap()).unwrap();
    let mut list = vec![];
    let mut receipt = false;
    for line in std::io::BufReader::new(file).lines().map_while(Result::ok) {
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let p = &v["payload"];
        let pending = !list.is_empty();
        observe(&mut list, &v, false);
        if pending && p["type"] == "function_call_output" && p["output"] == r#"{"accepted":true}"# {
            assert!(!list.is_empty());
            receipt = true;
        }
        if receipt && pending && p["type"] == "message" && p["role"] == "user" && list.is_empty() {
            return;
        }
    }
    panic!("no accepted and answered question found")
}
