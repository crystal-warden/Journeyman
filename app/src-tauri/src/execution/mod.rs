// The lldb-dap step debugger. Compiled out of the Mac App Store flavor: under the App Sandbox
// lldb-dap cannot attach to the learner's process.
#[cfg(not(feature = "app-store"))]
pub mod debugger;
pub mod exec;
pub mod interactive;
pub mod interactive_session;
pub mod output_flow;
// The socket copy serve mode shares with the inside half in src/bin/serve_bridge.rs.
#[cfg(unix)]
pub mod relay;
pub mod runner;
pub mod serve;
pub mod serve_commands;

#[cfg(test)]
mod exec_tests;
#[cfg(test)]
mod interactive_tests;
#[cfg(test)]
mod runner_tests;

#[cfg(not(feature = "app-store"))]
pub use debugger::*;

/// At quit, stop everything the app started on the learner's behalf: interactive programs, servers, the debugger
/// session, and then (through the reaper and the token sweep) anything else a run left, such as a test run still in
/// progress. The mentor's model server is stopped separately (lib.rs). Returns how many processes the sweep found.
pub fn stop_learner_processes_for_exit(data_dir: Option<&std::path::Path>) -> usize {
  let sessions = interactive::kill_all_for_exit();
  let _ = serve::stop(None);
  #[cfg(not(feature = "app-store"))]
  let _ = debugger::stop_debug_session();
  let swept = crate::sandbox::lifetime::sweep_own_at_quit(data_dir);
  if sessions > 0 || swept > 0 {
    log::info!("At quit: stopped {sessions} interactive program(s); the sweep found {swept} learner process(es).");
  }
  swept
}
pub use exec::*;
pub use interactive_session::*;
pub use runner::*;
pub use serve_commands::*;
