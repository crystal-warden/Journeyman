pub mod atomic_file;
mod disk_space;
#[cfg(target_os = "linux")]
pub mod render;
pub mod quarantine;
pub mod sweep;

pub use disk_space::{ensure_free_space, get_available_disk_space, shortfall_message};

/// The pack whose workspace the file, terminal, and sandbox commands act on. Set by `init_workspace`
/// when a pack becomes active. Each pack has its OWN directory, so switching packs never mixes or
/// deletes another pack's files: a learner who owns two packs keeps their work in both.
pub static ACTIVE_PACK: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
