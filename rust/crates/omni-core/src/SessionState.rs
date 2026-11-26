use crate::{context_message::ContextMessage, TokenEstimator};
use serde_json::{json, Value};
use std::collections::VecDeque;

const MAX_MESSAGE_BYTES: usize = 1024 * 1024;
const MAX_HISTORY_BYTES: usize = 8 * 1024 * 1024;

pub(crate) struct SessionState {
    messages: VecDeque<ContextMessage>,
    reasoning: VecDeque<String>,
    summary: String,
    pending_ops: Vec<Value>,
    closed: bool,
}

impl SessionState {
    pub(crate) fn new() -> Self {
        Self {
            messages: VecDeque::new(),
            reasoning: VecDeque::new(),
            summary: String::new(),
            pending_ops: Vec::new(),
            closed: false,
        }
    }
    pub(crate) fn push_message(&mut self, role: &'static str, text: &str) -> Result<(), String> {
        if self.closed {
            return Err("native session has shut down".into());
        }
        if text.len() > MAX_MESSAGE_BYTES {
            return Err("native session message exceeds 1 MiB".into());
        }
        if self.messages.len() >= 1024 || self.history_bytes() + text.len() > MAX_HISTORY_BYTES {
            self.compact();
        }
        self.messages.push_back(ContextMessage {
            role,
            text: text.into(),
        });
        Ok(())
    }
    pub(crate) fn push_reasoning(&mut self, text: &str) -> Result<(), String> {
        if self.closed {
            return Err("native session has shut down".into());
        }
        if text.len() > 65_536 {
            return Err("reasoning exceeds 64 KiB".into());
        }
        if self.reasoning.len() >= 32 {
            self.reasoning.pop_front();
        }
        self.reasoning.push_back(text.into());
        Ok(())
    }
    pub(crate) fn record_tool(&mut self, name: &str, output: &str) {
        let limit = MAX_MESSAGE_BYTES.saturating_sub(name.len() + 32);
        let end = output
            .char_indices()
            .map(|(index, _)| index)
            .take_while(|index| *index <= limit)
            .last()
            .unwrap_or(0);
        let content = if output.len() <= limit {
            format!("{name}: {output}")
        } else {
            format!("{name}: {} [truncated]", &output[..end])
        };
        let _ = self.push_message("tool", &content);
    }
    pub(crate) fn tokens(&self) -> usize {
        self.messages
            .iter()
            .map(|m| TokenEstimator::text(&m.text) + 4)
            .sum::<usize>()
            + self
                .reasoning
                .iter()
                .map(|text| TokenEstimator::text(text))
                .sum::<usize>()
            + TokenEstimator::text(&self.summary)
    }
    pub(crate) fn render(&self) -> String {
        let mut output = String::new();
        if !self.summary.is_empty() {
            output.push_str(&format!("[历史摘要]\n{}\n\n", self.summary));
        }
        if !self.reasoning.is_empty() {
            output.push_str("[推理摘要]\n");
            for text in &self.reasoning {
                output.push_str(&format!("- {text}\n"));
            }
            output.push('\n');
        }
        for message in &self.messages {
            output.push_str(&format!("{}: {}\n", message.role, message.text));
        }
        output
    }
    pub(crate) fn compact(&mut self) {
        if self.messages.len() <= 4 {
            return;
        }
        let mut summary = if self.summary.is_empty() {
            String::from("[摘要] ")
        } else {
            self.summary.clone()
        };
        while self.messages.len() > 4 {
            let message = self.messages.pop_front().expect("message count checked");
            if summary.len() < 2048 {
                summary.push_str(&format!(
                    "{}: {} ",
                    message.role,
                    message
                        .text
                        .split_whitespace()
                        .take(256)
                        .collect::<Vec<_>>()
                        .join(" ")
                ));
            }
        }
        self.summary = summary.chars().take(512).collect();
    }
    pub(crate) fn enqueue(&mut self, operations: Vec<Value>) {
        self.pending_ops.extend(operations);
    }
    pub(crate) fn take_ops(&mut self) -> Vec<Value> {
        std::mem::take(&mut self.pending_ops)
    }
    pub(crate) fn shutdown(&mut self) {
        self.closed = true;
        self.enqueue(vec![json!({"kind":"shutdown"})]);
    }
    pub(crate) fn is_closed(&self) -> bool {
        self.closed
    }
    fn history_bytes(&self) -> usize {
        self.messages.iter().map(|m| m.text.len()).sum()
    }
}
