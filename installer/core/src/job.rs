/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

//! Runs one install, repair or uninstall at a time in the background and
//! reports its state to the installer window, which polls it.

use crate::Progress;
use anyhow::Result;
use serde::Serialize;
use std::sync::{Arc, Mutex};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action { Install, Repair, Uninstall }

impl Action {
    pub fn parse(text: &str) -> Option<Self> {
        match text { "install" => Some(Action::Install), "repair" => Some(Action::Repair), "uninstall" => Some(Action::Uninstall), _ => None }
    }

    pub fn name(self) -> &'static str {
        match self { Action::Install => "install", Action::Repair => "repair", Action::Uninstall => "uninstall" }
    }
}

/// How an operation ended: a result word for the window and an optional notice.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Outcome {
    pub result: &'static str,
    pub warning: Option<String>,
}

impl Outcome {
    pub fn done(result: &'static str) -> Self { Outcome { result, warning: None } }
}

/// Carries out an operation for one Discord installation.
pub trait Operator: Send + Sync + 'static {
    fn run(&self, action: Action, path: &str, replace_other_mod: bool, progress: &dyn Progress) -> Result<Outcome>;
}

/// What the window reads while it polls.
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct Status {
    /// `idle`, `running`, `done` or `error`.
    pub state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub downloaded: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<f64>,
    pub result: String,
    pub error: String,
    pub warning: String,
}

/// The answer to a start request.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Started {
    pub started: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl Started {
    pub fn refused(error: impl Into<String>) -> Self { Started { started: false, error: Some(error.into()) } }
}

struct Reporter(Arc<Mutex<Status>>);

impl Progress for Reporter {
    fn report(&self, percent: f64, label: &str, megabytes: Option<(f64, f64)>) {
        let mut status = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if status.state != "running" { return; }
        status.percent = Some(percent);
        status.label = Some(label.to_string());
        status.downloaded = megabytes.map(|(downloaded, _)| downloaded);
        status.total = megabytes.map(|(_, total)| total);
    }
}

/// One background operation slot.
#[derive(Clone)]
pub struct Job {
    status: Arc<Mutex<Status>>,
}

impl Default for Job {
    fn default() -> Self { Job { status: Arc::new(Mutex::new(Status { state: "idle", ..Status::default() })) } }
}

impl Job {
    pub fn status(&self) -> Status {
        self.status.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
    }

    pub fn is_running(&self) -> bool { self.status().state == "running" }

    /// Starts `action` unless another operation is still running.
    pub fn start(&self, operator: Arc<dyn Operator>, action: &str, path: String, replace_other_mod: bool) -> Started {
        let Some(action) = Action::parse(action) else { return Started::refused("Choose Install, Repair or Uninstall.") };
        {
            let mut status = self.status.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            if status.state == "running" { return Started::refused("An operation is already running."); }
            *status = Status { state: "running", label: Some("Preparing…".into()), percent: Some(5.0), ..Status::default() };
        }
        let shared = self.status.clone();
        std::thread::spawn(move || {
            let reporter = Reporter(shared.clone());
            let outcome = operator.run(action, &path, replace_other_mod, &reporter);
            let mut status = shared.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            *status = match outcome {
                Ok(outcome) => Status { state: "done", result: outcome.result.into(), warning: outcome.warning.unwrap_or_default(), ..Status::default() },
                Err(error) => {
                    crate::log::write(format!("{} failed: {error:#}", action.name()));
                    Status { state: "error", error: error.to_string(), ..Status::default() }
                }
            };
        });
        Started { started: true, error: None }
    }

    /// Waits for the current operation, for command line modes and tests.
    pub fn wait(&self) -> Status {
        loop {
            let status = self.status();
            if status.state != "running" { return status; }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::bail;

    struct Slow;
    impl Operator for Slow {
        fn run(&self, action: Action, path: &str, _: bool, progress: &dyn Progress) -> Result<Outcome> {
            progress.report(50.0, "Halfway", Some((1.0, 2.0)));
            std::thread::sleep(std::time::Duration::from_millis(150));
            if path == "bad" { bail!("Broken {}", action.name()); }
            Ok(Outcome { result: "installed", warning: Some("Discord didn’t open".into()) })
        }
    }

    #[test]
    fn runs_one_operation_at_a_time() {
        let job = Job::default();
        assert!(job.start(Arc::new(Slow), "install", "good".into(), false).started);
        assert_eq!(job.start(Arc::new(Slow), "install", "good".into(), false), Started::refused("An operation is already running."));
        let done = job.wait();
        assert_eq!((done.state, done.result.as_str(), done.warning.as_str()), ("done", "installed", "Discord didn’t open"));
        assert!(job.start(Arc::new(Slow), "install", "bad".into(), false).started);
        assert_eq!(job.wait().error, "Broken install");
        assert!(!job.start(Arc::new(Slow), "delete", "good".into(), false).started);
    }
}
