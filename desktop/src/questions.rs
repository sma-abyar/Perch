use serde_json::Value;

#[derive(Default, Clone, serde::Serialize)]
pub(crate) struct Question {
    #[serde(skip)]
    call: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) form: Option<String>,
    #[serde(skip)]
    pub(crate) source: Option<Value>,
    #[serde(skip_serializing_if = "String::is_empty")]
    description: String,
    #[serde(skip)]
    index: usize,
    #[serde(skip)]
    asynchronous: bool,
    text: String,
    options: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    hints: Vec<String>,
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

fn add(list: &mut Vec<Question>, call: &str, data: &Value, asynchronous: bool) {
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
        let options = item["options"]
            .as_array()
            .into_iter()
            .flatten()
            .take(40)
            .filter_map(label)
            .collect();
        list.push(Question {
            call: call.into(),
            form: None,
            source: None,
            description: item["description"]
                .as_str()
                .unwrap_or_default()
                .chars()
                .take(1500)
                .collect(),
            index,
            asynchronous,
            text,
            options,
            hints: Vec::new(),
        });
    }
}

pub(crate) fn forms(data: &Value) -> Vec<Question> {
    let mut list = vec![];
    for item in data["data"].as_array().into_iter().flatten() {
        if let Some(id) = item["id"].as_str() {
            let before = list.len();
            add(&mut list, id, item, false);
            if list.len() == before + 1 && answer(item, 0).is_some() {
                list[before].hints = item["fields"][0]["options"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|o| {
                        o["description"]
                            .as_str()
                            .unwrap_or_default()
                            .chars()
                            .take(500)
                            .collect()
                    })
                    .collect();
                list[before].form = Some(id.into());
                list[before].source = Some(item.clone());
            }
        }
    }
    list
}

// A choice can only answer a complete single-field form. Keep the
// provider's option values on the Rust side, distinct from display labels.
pub(crate) fn answer(form: &Value, index: usize) -> Option<Value> {
    let id = form["id"].as_str()?;
    if id.is_empty()
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return None;
    }
    let [field] = form["fields"].as_array()?.as_slice() else {
        return None;
    };
    if field["type"] != "string"
        || field["hidden"] == true
        || !field["when"].is_null()
        || !form["questions"].is_null()
    {
        return None;
    }
    let key = field["key"].as_str()?;
    let options = field["options"].as_array()?;
    if key.is_empty()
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
    let value = options.get(index)?["value"].as_str()?;
    Some(serde_json::json!({"answer":{(key):value}}))
}

fn finish(list: &mut Vec<Question>, id: &Value, receipt: bool) {
    if let Some(id) = id.as_str() {
        list.retain(|q| q.call != id || (receipt && q.asynchronous))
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
        list.retain(|q| key[1] != q.call || key[2] != q.index);
    }
}

pub(crate) fn observe(list: &mut Vec<Question>, v: &Value, claude: bool) {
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
                        add(list, id, &part["input"], false)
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
        (Some("event_msg"), Some("request_user_input")) => {
            add(list, p["call_id"].as_str().unwrap_or("request"), p, false)
        }
        (Some("event_msg"), Some("user_input_response" | "request_user_input_response")) => {
            finish(list, &p["call_id"], false)
        }
        (Some("response_item"), Some("function_call" | "custom_tool_call"))
            if matches!(
                p["name"].as_str(),
                Some("request_user_input" | "request_user_input_async")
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
                add(
                    list,
                    id,
                    parsed.as_ref().unwrap_or(raw),
                    p["name"] == "request_user_input_async",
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
            answer(&form, 1),
            Some(json!({"answer":{"pick":"no_value"}}))
        );
        assert!(answer(&form, 2).is_none());
        form["fields"][0]["type"] = json!("multiselect");
        assert!(answer(&form, 0).is_none());
        form["fields"][0]["type"] = json!("string");
        form["fields"]
            .as_array_mut()
            .unwrap()
            .push(json!({"type":"string","key":"other"}));
        assert!(answer(&form, 0).is_none());
    }
    #[test]
    fn opencode_fields() {
        let q = forms(&json!({"data":[{"id":"f","title":"Form","fields":[{"label":"Choice?"}]}]}));
        assert_eq!(q[0].text, "Choice?");
    }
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
