pub mod capabilities;
pub mod chunker;
pub mod device_readiness;
pub mod embed;
pub mod embedder;
pub mod enabled;
pub mod first_run;
pub mod hardware;
pub mod model;
pub mod model_choice;
pub mod provenance;
pub mod settings;
pub mod trial;
pub mod user_override;
pub mod watermark;
pub mod sidecar;
pub mod status;

#[cfg(test)]
mod capabilities_tests;
#[cfg(test)]
mod first_run_tests;
#[cfg(test)]
mod hardware_tests;
#[cfg(test)]
mod model_choice_tests;
#[cfg(test)]
mod model_tests;
#[cfg(test)]
mod sidecar_tests;
#[cfg(test)]
mod status_tests;
#[cfg(test)]
mod trial_tests;
#[cfg(test)]
mod user_override_tests;

pub use capabilities::*;
pub use chunker::*;
pub use device_readiness::*;
pub use embedder::*;
pub use model::*;
pub use sidecar::*;
