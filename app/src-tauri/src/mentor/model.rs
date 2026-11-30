use super::*;
use futures_util::StreamExt;
use tauri::Emitter;
use tauri::Manager;

const MODEL_URL: &str = "https://huggingface.co/bartowski/Qwen_Qwen3-4B-Instruct-2507-GGUF/resolve/ae44f08e1392f39c0e474af10c3ff8355c8b6688/Qwen_Qwen3-4B-Instruct-2507-Q4_K_M.gguf";
const MODEL_SHA256: &str = "2fde00ce69dd4899c70d020845e2638353015bba0fdf161b3eb965f2bca4464e";
/// Google's own quantization-aware-trained 4-bit build (Apache-2.0), digest as published on 2026-10-21.
const GEMMA_31B_URL: &str = "https://huggingface.co/google/gemma-4-31B-it-qat-q4_0-gguf/resolve/59dde24573e7e61570dba08b18a2e1fe246955ed/gemma-4-31B_q4_0-it.gguf";
const GEMMA_31B_SHA256: &str = "179cfb99212709597eae5929112cfca677e1bbf566178b479ae1da0c4772874b";
/// LM Studio's Q4_K_M conversion of Ai2's OLMo 3 7B Instruct (Ai2 publishes no GGUF of its own), the file the mentor
/// evaluation ran; digest and size as its host publishes them (checked 2026-11-04).
const OLMO_3_URL: &str = "https://huggingface.co/lmstudio-community/Olmo-3-7B-Instruct-GGUF/resolve/893e8b40befaf8a27cadd1349c0a9cbbe529cffd/Olmo-3-7B-Instruct-Q4_K_M.gguf";
const OLMO_3_SHA256: &str = "a87e10578f328b087f888ac7bd1018555e26028a1130980f20312b4de3a10d70";

/// A chat template a model needs in place of the one embedded in its GGUF, written beside the model file and handed to
/// the server with `--chat-template-file`. Only the model that needs one carries one.
pub struct ChatTemplate {
  /// The file the text is written to, in the model's own folder (its name never ends in `.gguf`).
  pub template_name: &'static str,
  pub text: &'static str,
}

pub struct MentorModel {
  pub id: &'static str,
  /// What the window calls it.
  pub name: &'static str,
  /// Who made it, as the window says it.
  pub maker: &'static str,
  pub license: &'static str,
  pub params_b: f64,
  pub file: &'static str,
  pub url: &'static str,
  pub sha256: &'static str,
  /// Dedicated graphics memory the model needs, in GB (0: any device whose budget fits it). A dense model writes at
  /// the speed its memory is read, and shared memory (a GB10, Apple silicon) is read about a quarter as fast as a 24 GB
  /// card's: Gemma 4 31B wrote 7 tokens a second on the GB10, 30 s an answer, slower than the 4B on a processor.
  pub min_discrete_vram_gb: f64,
  /// The file's size in bytes, as its host reports it (checked 2026-10-29), so a download is refused before it starts
  /// when the disk cannot hold it; the free-space check adds its own margin.
  pub approx_bytes: u64,
  /// What the maker has published about the data the model was trained on, in one line, as the window says it. A
  /// test holds it to the words in app/src/features/mentor/modelInfo.ts.
  pub training_data: &'static str,
  /// The maker's own documentation of that data (a model card, or the datasets themselves).
  pub docs_url: &'static str,
  /// The chat template to serve in place of the embedded one, for a model whose embedded template the server cannot load.
  pub chat_template: Option<ChatTemplate>,
  /// The arguments that hold the model's server in the memory its tier has: one slot and a bounded prompt cache.
  pub server_args: &'static [&'static str],
  /// Offered as a choice where the device has the budget for it, and never the default: the recommended model of a tier
  /// is always one that is not an alternative.
  pub alternative: bool,
}

/// Ai2's own chat template for OLMo 3 Instruct, with its two `tools` tests made undefined-safe (`tools is not defined or
/// tools is none`, `tools is defined and tools is not none`). The template embedded in the GGUF fails to load in
/// llama-server ("Unknown (built-in) filter 'tojson' for type Undefined (hint: 'tools')"), because it tests `tools is
/// none`, which is false when the chat has no tools at all. With no tools the prompt it renders is the official one's
/// (checked through the server's `/apply-template`, 2026-11-04).
const OLMO_3_CHAT_TEMPLATE: &str = include_str!("chat_templates/olmo-3-7b-instruct.jinja");

/// Largest first; the last entry serves any device that runs a model at all. Measured with the mentor evaluation: Gemma 4 31B kept every one of the mentor's rules on the 30 questions, where the 4B
/// kept 19 and a 122B 20. Only models that passed that evaluation are listed: Ministral 3 3B and SmolLM3 3B did not (they
/// wrote out solutions or invented the learner's code) and are not offered.
/// One slot (the mentor asks one question at a time) and at most 512 MiB for the server's host-side prompt cache. The
/// shipped llama-server's defaults are a cache of 8,192 MiB and as many slots as it picks, and the prompt cache is kept
/// in ordinary memory on top of the model.
pub const DEFAULT_SERVER_ARGS: &[&str] = &["--parallel", "1", "--cache-ram", "512"];

/// Seconds without a request after which the server unloads the model and gives its memory back; the next request
/// loads it again and waits for that (a few seconds for the 4B, longer for the 31B). Added for every model.
pub const SLEEP_IDLE_SECONDS: &str = "300";

pub const MENTOR_MODELS: &[MentorModel] = &[
  MentorModel {
    id: "gemma-4-31b-it-qat-q4_0",
    name: "Gemma 4 31B",
    maker: "Google DeepMind",
    license: "Apache-2.0",
    params_b: 31.0,
    file: "gemma-4-31B_q4_0-it.gguf",
    url: GEMMA_31B_URL,
    sha256: GEMMA_31B_SHA256,
    min_discrete_vram_gb: 24.0,
    // 31 billion parameters at 4.5 bits each is about 17.4 GB.
    approx_bytes: 17_651_001_568,
    training_data: "Google's model card describes the data by kind (web documents in over 140 languages, code, mathematics and images, to January 2025) and names no datasets.",
    docs_url: "https://huggingface.co/google/gemma-4-31B-it",
    chat_template: None,
    server_args: DEFAULT_SERVER_ARGS,
    alternative: false,
  },
  MentorModel {
    id: "olmo-3-7b-instruct-q4km",
    name: "OLMo 3 7B Instruct",
    maker: "the Allen Institute for AI (Ai2)",
    license: "Apache-2.0",
    params_b: 7.0,
    file: "Olmo-3-7B-Instruct-Q4_K_M.gguf",
    url: OLMO_3_URL,
    sha256: OLMO_3_SHA256,
    min_discrete_vram_gb: 0.0,
    // The Q4_K_M file, as its host reports it (checked 2026-11-04).
    approx_bytes: 4_471_601_152,
    training_data: "Fully published. Ai2 releases the data it pretrained on (Dolma 3) and the data it tuned on (Dolci), so anyone can read them.",
    docs_url: "https://huggingface.co/datasets/allenai/dolma3_mix-6T-1025-7B",
    chat_template: Some(ChatTemplate { template_name: "olmo-3-7b-instruct.chat-template.jinja", text: OLMO_3_CHAT_TEMPLATE }),
    // One slot and no prompt cache: its cache is full width (about 4 GB at 8,192 tokens a slot), and with the server's
    // defaults the evaluation's 12 GB cap killed it. These two held it near 7 GB.
    server_args: &["--parallel", "1", "--cache-ram", "0"],
    alternative: true,
  },
  MentorModel {
    id: "qwen3-4b-instruct-2507-q4km",
    name: "Qwen3-4B-Instruct-2507",
    maker: "the Qwen team at Alibaba Cloud",
    license: "Apache-2.0",
    params_b: 4.0,
    file: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf",
    url: MODEL_URL,
    sha256: MODEL_SHA256,
    min_discrete_vram_gb: 0.0,
    // The Q4_K_M file of a 4 billion parameter model is about 2.5 GB.
    approx_bytes: 2_497_280_736,
    training_data: "Not published. Alibaba names no datasets, and the model card says nothing about the training data.",
    docs_url: "https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507",
    chat_template: None,
    server_args: DEFAULT_SERVER_ARGS,
    alternative: false,
  },
];

/// The mentor model file this device should SERVE, if one is already on disk — the single source of
/// truth for both the presence check and the sidecar. Order: `JOURNEYMAN_MODEL_PATH`, then this
/// device's tier model, then any catalog model, then `model.gguf`, then ANY `*.gguf` in the app data
/// dir. That last case is the fix for "asks to download every run": a model downloaded by an EARLIER
/// version (e.g. an older Qwen the catalog has since replaced) is still a valid GGUF the sidecar can
/// serve — we must never re-request a multi-GB download for a model that already exists locally.
pub fn installed_model_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
  if let Some(path) = std::env::var("JOURNEYMAN_MODEL_PATH").ok().map(std::path::PathBuf::from) {
    if path.exists() {
      return Some(path);
    }
  }
  let app_dir = app.path().app_data_dir().ok()?;
  let wanted = resolved_mentor_model();
  let preferred = app_dir.join(wanted.file);
  if preferred.exists() {
    return Some(preferred);
  }
  // A catalogue model this device is not given is never served on its own: one downloaded only to test it (trial.rs)
  // serves once the learner chooses it, and not before.
  let device = capabilities::probe_device();
  let servable = |file: &str| match MENTOR_MODELS.iter().find(|m| m.file == file) {
    Some(m) => m.file == wanted.file || recommended_for(m, &device),
    None => true,
  };
  for model in MENTOR_MODELS {
    let candidate = app_dir.join(model.file);
    if servable(model.file) && candidate.exists() {
      return Some(candidate);
    }
  }
  let generic = app_dir.join("model.gguf");
  if generic.exists() {
    return Some(generic);
  }
  // Any previously-downloaded GGUF still serves. Deterministic pick (sorted) so repeated runs choose
  // the same file when several are present.
  if let Ok(entries) = std::fs::read_dir(&app_dir) {
    let mut ggufs: Vec<std::path::PathBuf> = entries
      .flatten()
      .map(|e| e.path())
      .filter(|p| {
        p.is_file()
          && p.extension()
            .map(|x| x.eq_ignore_ascii_case("gguf"))
            .unwrap_or(false)
          && p.file_name().is_some_and(|f| servable(&f.to_string_lossy()))
      })
      .collect();
    ggufs.sort();
    if let Some(p) = ggufs.into_iter().next() {
      return Some(p);
    }
  }
  None
}

/// Whether this device will serve the installed model (a model is installed and the tier allows a local model): when
/// it is and nothing answers yet, the server is starting, and the mentor says so instead of offering a download.
#[tauri::command]
pub fn mentor_will_serve(app: tauri::AppHandle) -> bool {
  capabilities::local_model_allowed() && installed_model_path(&app).is_some()
}

/// The mentor model currently loaded — its file name, minus the `.gguf` extension — or None in the
/// model-less fallback. Purely for transparency: the UI names what is answering. It is NOT a
/// selection surface; which model serves is decided by `installed_model_path`, not the learner.
#[tauri::command]
pub fn serving_model(app: tauri::AppHandle) -> Option<String> {
  installed_model_path(&app).and_then(|p| {
    p.file_stem()
      .or_else(|| p.file_name())
      .map(|f| f.to_string_lossy().into_owned())
  })
}

/// Download `url` to `final_path`, optionally verifying its SHA-256.
///
/// When `expected_sha256` is `Some`, the digest is computed **while streaming** (no second pass over a
/// multi-gigabyte file) and checked before the temp file is promoted. A mismatch deletes the partial
/// download and fails — the artifact is never left where the app could load it. This matters because the
/// things we download are the things we then execute or feed to a parser: the toolchain, the llama.cpp
/// sidecar, and the GGUF weights.
pub(crate) async fn download_file_stream<F>(
  url: &str,
  temp_path: &std::path::Path,
  final_path: &std::path::Path,
  expected_sha256: Option<&str>,
  cancel: &std::sync::atomic::AtomicBool,
  progress_callback: F,
) -> Result<(), String>
where
  F: Fn(u64, u64, f64) + Send + 'static,
{
  let result = download_to_part_file(url, temp_path, final_path, expected_sha256, cancel, progress_callback).await;
  if result.is_err() {
    // A failed download (the line dropped, the disk filled) leaves a partial file that nothing reads again: the next
    // attempt starts from the first byte. Removed here, and at start for what a killed app left (platform/sweep.rs).
    let _ = std::fs::remove_file(temp_path);
  }
  result
}

async fn download_to_part_file<F>(
  url: &str,
  temp_path: &std::path::Path,
  final_path: &std::path::Path,
  expected_sha256: Option<&str>,
  cancel: &std::sync::atomic::AtomicBool,
  progress_callback: F,
) -> Result<(), String>
where
  F: Fn(u64, u64, f64) + Send + 'static,
{
  use sha2::{Digest, Sha256};
  crate::offline::refuse_if_offline(crate::offline::Purpose::Download)?;

  // Timeouts for a stalled connection (a hung download used to wait for ever), none for the whole transfer, which is
  // gigabytes on a slow line.
  let client = reqwest::Client::builder()
    .connect_timeout(std::time::Duration::from_secs(30))
    .read_timeout(std::time::Duration::from_secs(60))
    .build()
    .map_err(|e| e.to_string())?;
  let response = client.get(url).send().await.map_err(|e| e.to_string())?;
  // An error page is not the model: refused here rather than downloaded whole and failed by its checksum.
  if !response.status().is_success() {
    return Err(format!("The download server answered {}", response.status()));
  }

  let total_size = response.content_length().unwrap_or(0);

  let mut file = std::fs::File::create(temp_path).map_err(|e| e.to_string())?;
  let mut stream = response.bytes_stream();
  let mut downloaded: u64 = 0;
  let mut hasher = Sha256::new();

  let mut last_report: Option<std::time::Instant> = None;
  while let Some(chunk_result) = stream.next().await {
    if cancel.load(std::sync::atomic::Ordering::Acquire) {
      drop(file);
      let _ = std::fs::remove_file(temp_path);
      return Err(CANCELLED.into());
    }
    let chunk = chunk_result.map_err(|e| e.to_string())?;
    std::io::Write::write_all(&mut file, &chunk).map_err(|e| e.to_string())?;
    if expected_sha256.is_some() {
      hasher.update(&chunk);
    }
    downloaded += chunk.len() as u64;
    // A few reports a second, not one per network chunk (about 150,000 window events for the 2.5 GB model); the last
    // chunk always reports, so the bar reaches 100%.
    let due = last_report.map_or(true, |t| t.elapsed() >= std::time::Duration::from_millis(200));
    if due || downloaded == total_size {
      last_report = Some(std::time::Instant::now());
      let percentage = if total_size > 0 {
        (downloaded as f64 / total_size as f64) * 100.0
      } else {
        0.0
      };
      progress_callback(downloaded, total_size, percentage);
    }
  }

  if let Some(expected) = expected_sha256 {
    let actual = crate::encoding::hex(&hasher.finalize());
    if !actual.eq_ignore_ascii_case(expected) {
      // Never promote an artifact we cannot vouch for.
      let _ = std::fs::remove_file(temp_path);
      return Err(format!(
        "Integrity check FAILED for {url}: expected sha256 {expected}, got {actual}. \
         The download was discarded."
      ));
    }
  }

  std::fs::rename(temp_path, final_path).map_err(|e| e.to_string())?;
  Ok(())
}

/// The largest manifest model whose size fits the device's interactive budget, never an alternative — floor otherwise.
/// (The floor model runs on the 8 GB tier by measurement, so "fits" is not re-litigated here.) This is the tier's
/// recommended default; the models it can choose from instead are `offered_models_for`.
pub fn mentor_model_for(interactive_budget_b: f64, discrete_vram_gb: f64) -> &'static MentorModel {
  MENTOR_MODELS
    .iter()
    .find(|m| !m.alternative && fits_budget(m, interactive_budget_b, discrete_vram_gb))
    .unwrap_or(&MENTOR_MODELS[MENTOR_MODELS.len() - 1])
}

fn fits_budget(m: &MentorModel, interactive_budget_b: f64, discrete_vram_gb: f64) -> bool {
  m.params_b <= interactive_budget_b && discrete_vram_gb >= m.min_discrete_vram_gb
}

/// The models a device with this budget may choose from, largest first: every catalogue model that passed the mentor
/// evaluation and fits the budget, and always the floor model (it runs on any device that runs a model), so the
/// recommended default (`mentor_model_for`) is always among them. Empty on the floor tier, which runs no local model.
pub fn offered_models_for(interactive_budget_b: f64, discrete_vram_gb: f64) -> Vec<&'static MentorModel> {
  if interactive_budget_b <= 0.0 {
    return Vec::new();
  }
  let floor = MENTOR_MODELS.len() - 1;
  MENTOR_MODELS
    .iter()
    .enumerate()
    .filter(|(i, m)| *i == floor || fits_budget(m, interactive_budget_b, discrete_vram_gb))
    .map(|(_, m)| m)
    .collect()
}

/// The device's graphics memory as the catalogue counts it: dedicated memory only, never a unified pool.
fn dedicated_vram_gb(device: &capabilities::Device) -> f64 {
  if device.unified {
    0.0
  } else {
    device.vram_gb
  }
}

/// The models offered on this device, with the learner's test choice (user_override.rs) honoured in its budget.
pub fn offered_for(device: &capabilities::Device, tested: Option<&MentorModel>) -> Vec<&'static MentorModel> {
  let budget = super::user_override::apply(capabilities::budget_params(device), tested);
  offered_models_for(budget.interactive, dedicated_vram_gb(device))
}

/// The model the device estimate gives this device, or None on the floor tier, which runs no local model.
pub fn estimated_model_for(device: &capabilities::Device) -> Option<&'static MentorModel> {
  let budget = capabilities::budget_params(device);
  (capabilities::device_tier(&budget) != "floor").then(|| mentor_model_for(budget.interactive, dedicated_vram_gb(device)))
}

/// Whether the estimate recommends `model` on this device: the device runs a local model and `model` is no larger
/// than the one the estimate gives it. An alternative is recommended nowhere, only offered.
pub fn recommended_for(model: &MentorModel, device: &capabilities::Device) -> bool {
  !model.alternative && estimated_model_for(device).is_some_and(|given| model.params_b <= given.params_b)
}

/// Share of system memory a model under test may take; the rest stays with the system and the app.
const TEST_MEMORY_SHARE: f64 = 0.75;
/// The model's file and its working memory (the cache for a small context, the server itself), as a factor on the file.
const TEST_MEMORY_FACTOR: f64 = 1.2;

/// Whether `model` fits in this device's memory at all, the hard bound on the test (trial.rs): three quarters of the
/// system memory, plus a discrete card's own memory. A model that does not fit would push the computer into swapping,
/// so it is not tested, recommended or not.
pub fn fits_in_memory(model: &MentorModel, device: &capabilities::Device) -> bool {
  let discrete = if device.unified { 0.0 } else { device.vram_gb };
  let room_gb = device.ram_gb * TEST_MEMORY_SHARE + discrete;
  (model.approx_bytes as f64 / 1e9) * TEST_MEMORY_FACTOR <= room_gb
}

/// The mentor model this device should download and serve, from the learner's choices and the estimate. A model the
/// learner chose among the offered ones (model_choice.rs) is served while it is still offered here; else the model
/// chosen after a test (user_override.rs); else the estimate's recommended default. Pure in its inputs, for the tests.
pub fn resolve_model_with(
  device: &capabilities::Device,
  tested: Option<&'static MentorModel>,
  chosen: Option<&'static MentorModel>,
) -> &'static MentorModel {
  if let Some(c) = chosen {
    if offered_for(device, tested).iter().any(|m| m.file == c.file) {
      return c;
    }
  }
  if let Some(t) = tested {
    return t;
  }
  let budget = capabilities::budget_params(device);
  mentor_model_for(budget.interactive, dedicated_vram_gb(device))
}

/// The mentor model this device serves and downloads now (`resolve_model_with` on this device and the saved choices).
pub fn resolved_mentor_model() -> &'static MentorModel {
  resolve_model_with(&capabilities::probe_device(), super::user_override::current_model(), super::model_choice::current_model())
}

/// The catalogue model a file path names, by its file name.
pub fn model_for_path(path: &std::path::Path) -> Option<&'static MentorModel> {
  let name = path.file_name()?.to_string_lossy();
  MENTOR_MODELS.iter().find(|m| m.file == name)
}

/// Write the model's replacement chat template beside the model file, unless it is there already with the same text,
/// and return its path; None for a model that serves with the template embedded in its GGUF (or a file the catalogue
/// does not describe). The server reads it from disk, so this runs before every start.
pub fn ensure_chat_template(model_path: &std::path::Path) -> Option<std::path::PathBuf> {
  let template = model_for_path(model_path)?.chat_template.as_ref()?;
  let path = model_path.with_file_name(template.template_name);
  if std::fs::read_to_string(&path).is_ok_and(|on_disk| on_disk == template.text) {
    return Some(path);
  }
  match std::fs::write(&path, template.text) {
    Ok(()) => Some(path),
    Err(e) => {
      log::warn!("Could not write the chat template {}: {e}", path.display());
      None
    }
  }
}

/// `--chat-template-file` for a model that needs a template of its own: the path `ensure_chat_template` writes, which
/// the caller writes first. Empty for every other model.
pub fn chat_template_args(model_path: &std::path::Path) -> Vec<String> {
  match model_for_path(model_path).and_then(|m| m.chat_template.as_ref()) {
    Some(template) => vec!["--chat-template-file".into(), model_path.with_file_name(template.template_name).to_string_lossy().into_owned()],
    None => Vec::new(),
  }
}

/// The mentor server's arguments that hold the model in its tier's memory (the catalogue's `server_args`, or the
/// defaults above for a file the catalogue does not know) and unload it when idle; the test server sizes itself and uses
/// none of these.
pub fn memory_args(model_path: &std::path::Path) -> Vec<String> {
  let args = model_for_path(model_path).map(|m| m.server_args).unwrap_or(DEFAULT_SERVER_ARGS);
  let mut out: Vec<String> = args.iter().map(|a| a.to_string()).collect();
  out.extend(["--sleep-idle-seconds".to_string(), SLEEP_IDLE_SECONDS.to_string()]);
  out
}

/// The file of the model this device would download, so the window can describe it (modelInfo.ts).
#[tauri::command]
pub fn mentor_model_file() -> String {
  resolved_mentor_model().file.to_string()
}

/// What the model picker shows (MentorModelChoice.tsx): the files of the models offered on this device, largest first, the
/// one recommended, the one in service, and which are on disk. The words about each model are in modelInfo.ts, held to
/// the catalogue by a test.
#[derive(Debug, serde::Serialize)]
pub struct ModelChoices {
  /// The device tier: "floor", "mid" or "full". Nothing is offered on the floor tier.
  pub tier: String,
  pub offered: Vec<String>,
  /// The tier's recommended default (`mentor_model_for`); None when nothing is offered.
  pub recommended: Option<String>,
  /// The model the mentor uses now; None when nothing is offered.
  pub selected: Option<String>,
  pub downloaded: Vec<String>,
}

/// The pure part of `mentor_model_choices`, for the tests: `on_disk` says which catalogue files exist.
pub fn choices_for(
  device: &capabilities::Device,
  tested: Option<&'static MentorModel>,
  chosen: Option<&'static MentorModel>,
  on_disk: impl Fn(&str) -> bool,
) -> ModelChoices {
  let budget = super::user_override::apply(capabilities::budget_params(device), tested);
  let tier = capabilities::device_tier(&budget);
  let mut offered = offered_for(device, tested);
  let selected = (tier != "floor").then(|| resolve_model_with(device, tested, chosen));
  // A model chosen after a test of this computer can be one the tier does not offer; it is listed so the picker never
  // shows a model in service that it does not name.
  if let Some(s) = selected {
    if !offered.iter().any(|m| m.file == s.file) {
      offered.insert(0, s);
    }
  }
  let recommended = (!offered.is_empty()).then(|| mentor_model_for(capabilities::budget_params(device).interactive, dedicated_vram_gb(device)));
  ModelChoices {
    tier: tier.to_string(),
    downloaded: offered.iter().filter(|m| on_disk(m.file)).map(|m| m.file.to_string()).collect(),
    offered: offered.iter().map(|m| m.file.to_string()).collect(),
    recommended: recommended.map(|m| m.file.to_string()),
    selected: selected.map(|m| m.file.to_string()),
  }
}

/// The models this device may choose among, for the picker in Settings and in the download offer.
#[tauri::command]
pub fn mentor_model_choices(app: tauri::AppHandle) -> Result<ModelChoices, String> {
  let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
  Ok(choices_for(&capabilities::probe_device(), super::user_override::current_model(), super::model_choice::current_model(), |f| {
    dir.join(f).is_file()
  }))
}

/// The learner's choice of one of the offered models, saved, and served at once when it is on disk. Anything not
/// offered on this device is refused, so the choice can only ever be a model that passed the mentor evaluation.
#[tauri::command]
pub fn choose_mentor_model(app: tauri::AppHandle, model_file: String) -> Result<(), String> {
  let device = capabilities::probe_device();
  let tested = super::user_override::current_model();
  let model = offered_for(&device, tested)
    .into_iter()
    .find(|m| m.file == model_file)
    .ok_or_else(|| format!("{model_file} is not a mentor model offered on this computer."))?;
  let before = resolved_mentor_model().file;
  let chosen_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
  super::settings::MODEL_CHOICE.set(super::model_choice::ModelChoice { model_file: model.file.to_string(), chosen_at })?;
  if resolved_mentor_model().file != before {
    // Off the command's thread: stopping and starting the server waits for its port.
    std::thread::spawn(move || crate::restart_mentor(&app));
  }
  Ok(())
}

/// The maker's documentation page for a catalogue model, by its file name. Only these pages can be opened from the
/// window: the command takes a model, never an address.
pub fn docs_url_for(model_file: &str) -> Result<&'static str, String> {
  MENTOR_MODELS
    .iter()
    .find(|m| m.file == model_file)
    .map(|m| m.docs_url)
    .ok_or_else(|| format!("{model_file} is not a mentor model this app knows."))
}

/// Open a model's training data documentation in the learner's web browser (the picker's link). The app makes no
/// request itself: the browser does, when the learner clicks, and the window shows the page's address beside the link.
#[tauri::command]
pub fn open_model_docs(model_file: String) -> Result<(), String> {
  let url = docs_url_for(&model_file)?;
  let opener = if cfg!(target_os = "macos") {
    "open"
  } else if cfg!(target_os = "windows") {
    "explorer"
  } else {
    "xdg-open"
  };
  let mut child = std::process::Command::new(opener).arg(url).spawn().map_err(|e| format!("could not open {url}: {e}"))?;
  // Reaped when it exits, so each click leaves no zombie behind.
  std::thread::spawn(move || child.wait());
  Ok(())
}

/// The model this device serves, when it is not the one this version gives it: a file an earlier version downloaded
/// still serves (installed_model_path), but the mentor's checks are measured on the current models, so the window
/// offers the download. None when the right model is served, when none is installed (the usual offer covers that),
/// when JOURNEYMAN_MODEL_PATH chooses the model, or on the floor tier.
pub fn upgrade_from(served: Option<&std::path::Path>, wanted: &MentorModel, env_override: bool, allowed: bool) -> Option<String> {
  let served = served?;
  if env_override || !allowed {
    return None;
  }
  let file = served.file_name()?.to_string_lossy().into_owned();
  (file != wanted.file).then_some(file)
}

/// The file of an outdated model being served, if any (upgrade_from), for the mentor's one-time offer.
#[tauri::command]
pub fn model_upgrade(app: tauri::AppHandle) -> Option<String> {
  // A learner who chose another offered model is waiting on its download, which Settings offers: the served file is a
  // current catalogue model, not an outdated one.
  if super::model_choice::current_model().is_some() && installed_model_path(&app).is_some_and(|p| model_for_path(&p).is_some()) {
    return None;
  }
  upgrade_from(
    installed_model_path(&app).as_deref(),
    resolved_mentor_model(),
    std::env::var_os("JOURNEYMAN_MODEL_PATH").is_some(),
    capabilities::local_model_allowed(),
  )
}

/// Set by `cancel_model_download`; the download loop stops at its next chunk and removes the partial file.
static CANCEL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// The error a cancelled download ends with, told apart from a failure by the task that emits the outcome.
pub(crate) const CANCELLED: &str = "cancelled";

/// Stop the model download in progress, if any: the partial file is removed and the webview hears `download-cancelled`.
#[tauri::command]
pub fn cancel_model_download() {
  if DOWNLOADING.load(std::sync::atomic::Ordering::Acquire) {
    CANCEL.store(true, std::sync::atomic::Ordering::Release);
  }
}

/// One model download at a time: two (a double click, a remounted panel) wrote the same `.part` file at once, which
/// then failed its checksum, after downloading gigabytes twice.
static DOWNLOADING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Download this device's mentor model, or, with `model_file`, a catalogue model the learner chose to test
/// (Options > Test This Computer for the Mentor, trial.rs). A model for the test is fetched after the window has shown
/// its size and the warning, even on the floor tier, and is not served when it arrives: the mentor goes on as it was.
#[tauri::command]
pub async fn start_model_download(app: tauri::AppHandle, model_file: Option<String>) -> Result<(), String> {
  let wanted = resolved_mentor_model();
  let model = match model_file.as_deref() {
    None => wanted,
    Some(file) => MENTOR_MODELS
      .iter()
      .find(|m| m.file == file)
      .ok_or_else(|| format!("{file} is not a mentor model this app knows."))?,
  };
  let for_test = model.file != wanted.file;
  // Refused here as well as in the download itself, so the reason comes back to the button that was pressed.
  crate::offline::refuse_if_offline(crate::offline::Purpose::Download)?;
  if !for_test && !capabilities::local_model_allowed() {
    return Err("This device is on the floor tier: a local mentor model would take the memory and cores your own programs need, so none is downloaded.".into());
  }
  let url = model.url.to_string();
  let sha256 = model.sha256;

  let app_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
  if !app_dir.exists() {
    std::fs::create_dir_all(&app_dir).map_err(|e| e.to_string())?;
  }

  // Before anything is written: a download that fills the disk fails after minutes, with the partial file in the way.
  crate::platform::ensure_free_space(&app_dir, "the mentor's model", model.approx_bytes)?;

  let final_path = app_dir.join(model.file);
  let temp_path = app_dir.join(format!("{}.part", model.file));

  use std::sync::atomic::Ordering;
  if DOWNLOADING.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
    return Ok(()); // already downloading: its progress events are the answer
  }
  CANCEL.store(false, Ordering::Release);
  tauri::async_runtime::spawn(async move {
    struct Done;
    impl Drop for Done {
      fn drop(&mut self) {
        DOWNLOADING.store(false, std::sync::atomic::Ordering::Release);
      }
    }
    let _done = Done;
    #[derive(serde::Serialize, Clone)]
    struct ProgressPayload {
      downloaded: u64,
      total: u64,
      percentage: f64,
    }

    let app_clone = app.clone();
    // A model fetched only to test it is not the mentor's: the mentor's status does not follow it.
    if !for_test {
      crate::mentor::status::download_progress(0.0);
      crate::emit_mentor_status(&app);
    }
    let res = download_file_stream(&url, &temp_path, &final_path, Some(sha256), &CANCEL, move |downloaded, total, percentage| {
      let _ = app_clone.emit("download-progress", ProgressPayload {
        downloaded,
        total,
        percentage,
      });
      // The status event once per whole percent, not for every chunk.
      if !for_test && crate::mentor::status::download_progress(percentage) {
        crate::emit_mentor_status(&app_clone);
      }
    }).await;

    // Ended, whichever way: the status no longer says downloading (the restart below then says starting).
    if !for_test {
      crate::mentor::status::download_ended();
    }
    match res {
      Ok(()) => {
        // Serve it now, not at the next start, in place of any older model still being served; the webview hears
        // "complete" after the server has been started. A model fetched for a test leaves the mentor as it is.
        if !for_test {
          crate::restart_mentor(&app);
        }
        let _ = app.emit("download-complete", ());
      }
      Err(e) if e == CANCELLED => {
        if !for_test {
          crate::emit_mentor_status(&app);
        }
        let _ = app.emit("download-cancelled", ());
      }
      Err(e) => {
        if !for_test {
          crate::emit_mentor_status(&app);
        }
        let _ = app.emit("download-error", e);
      }
    }
  });

  Ok(())
}
