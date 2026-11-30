//! Tests for `status.rs`.

use super::status::{derive, Facts, MentorStatus, StopReason};

fn facts() -> Facts {
  Facts {
    downloading: None,
    model: Some("Qwen3-4B".into()),
    running: false,
    port: None,
    attempted: false,
    wanted: true,
    server_file_exists: true,
    server_path: "C:\\app\\llama-server.exe".into(),
  }
}

#[test]
fn no_model_and_no_download_is_not_downloaded() {
  let f = Facts { model: None, ..facts() };
  assert_eq!(derive(&f), MentorStatus::NotDownloaded);
}

#[test]
fn a_download_under_way_reports_its_percent() {
  let f = Facts { model: None, downloading: Some(42), ..facts() };
  assert_eq!(derive(&f), MentorStatus::Downloading { percent: 42 });
  let over = Facts { model: None, downloading: Some(250), ..facts() };
  assert_eq!(derive(&over), MentorStatus::Downloading { percent: 100 });
}

#[test]
fn a_started_server_is_starting_until_it_reports_a_port_and_then_ready() {
  let starting = Facts { running: true, attempted: true, ..facts() };
  assert_eq!(derive(&starting), MentorStatus::Starting { model: Some("Qwen3-4B".into()) });
  let ready = Facts { port: Some(4242), ..starting };
  assert_eq!(derive(&ready), MentorStatus::Ready { model: Some("Qwen3-4B".into()) });
}

#[test]
fn a_server_that_ended_with_its_file_gone_is_stopped_as_server_missing() {
  // The Avast case: the model is on disk, the server exited, and llama-server.exe is no longer there.
  let f = Facts { attempted: true, server_file_exists: false, ..facts() };
  match derive(&f) {
    MentorStatus::Stopped { reason, server_path, .. } => {
      assert_eq!(reason, StopReason::ServerMissing);
      assert!(server_path.ends_with("llama-server.exe"));
    }
    other => panic!("expected stopped, got {other:?}"),
  }
}

#[test]
fn a_server_that_ended_with_its_file_present_is_stopped_as_exited() {
  let f = Facts { attempted: true, ..facts() };
  assert!(matches!(derive(&f), MentorStatus::Stopped { reason: StopReason::Exited, .. }));
}

#[test]
fn a_model_on_disk_is_never_not_downloaded() {
  for attempted in [false, true] {
    for wanted in [false, true] {
      for server_file_exists in [false, true] {
        let f = Facts { attempted, wanted, server_file_exists, ..facts() };
        assert_ne!(derive(&f), MentorStatus::NotDownloaded);
      }
    }
  }
}

#[test]
fn before_the_first_start_a_wanted_mentor_is_starting_not_stopped() {
  assert!(matches!(derive(&facts()), MentorStatus::Starting { .. }));
  let unwanted = Facts { wanted: false, ..facts() };
  assert!(matches!(derive(&unwanted), MentorStatus::Stopped { .. }));
}

#[test]
fn a_running_server_is_ready_even_while_an_upgrade_downloads() {
  let f = Facts { running: true, port: Some(1), downloading: Some(10), attempted: true, ..facts() };
  assert!(matches!(derive(&f), MentorStatus::Ready { .. }));
}

#[test]
fn the_wire_shape_is_tagged_snake_case() {
  let json = serde_json::to_string(&MentorStatus::Downloading { percent: 7 }).unwrap();
  assert_eq!(json, r#"{"state":"downloading","percent":7}"#);
  let stopped = MentorStatus::Stopped { reason: StopReason::ServerMissing, model: None, server_path: "p".into() };
  let json = serde_json::to_string(&stopped).unwrap();
  assert!(json.contains(r#""state":"stopped""#) && json.contains(r#""reason":"server_missing""#), "{json}");
}

#[test]
fn download_progress_reports_only_a_changed_whole_percent() {
  use super::status::{download_ended, download_progress, downloading};
  download_ended();
  assert!(download_progress(10.2));
  assert!(!download_progress(10.9));
  assert!(download_progress(11.0));
  assert_eq!(downloading(), Some(11));
  download_ended();
  assert_eq!(downloading(), None);
}
