//! Print what tier THIS machine resolves to.
//!
//! The fastest way to answer "why is that feature locked?" on a real device — especially on a
//! platform we cannot test from here. Run it on the device before debugging the UI.
//!
//!     cargo run --example probe
//!     JOURNEYMAN_FORCE_RAM_GB=8 JOURNEYMAN_FORCE_VRAM_GB=0 cargo run --example probe   # floor tier
//!
//! The FORCE_* knobs preview any tier without owning the hardware, and a container memory limit
//! (`docker run --memory=8g`) is honoured too, so the floor can be exercised honestly.

fn main() {
    let device = app_lib::mentor::capabilities::probe_device();
    let resolution = match app_lib::mentor::capabilities::resolve_for(device.clone(), "adult", "individual") {
        Ok(r) => r,
        Err(e) => {
            eprintln!("capability resolution failed: {e}");
            std::process::exit(1);
        }
    };

    println!("=== JOURNEYMAN CAPABILITY PROBE ===\n");
    println!("Device");
    println!("  RAM            {} GB  (source: {})", device.ram_gb, device.ram_source);
    println!(
        "  Accelerator    {} GB  ({})",
        device.vram_gb,
        if device.unified { "unified memory" } else { "discrete / none" }
    );
    println!("  CPU cores      {}", device.cpu_cores);

    println!("  Device tier    {}", resolution.tier);

    let b = &resolution.budget_params;
    println!("\nModel budget (billions of params, q4)");
    println!(
        "  realtime {}B  ·  interactive {}B  ·  batch {}B",
        b.realtime, b.interactive, b.batch
    );

    println!("\nCapabilities");
    for cap in &resolution.capabilities {
        let mark = if cap.enabled { "ON " } else { "off" };
        let why = if cap.enabled {
            String::new()
        } else {
            format!("   ({})", cap.reason)
        };
        println!("  [{mark}] {}{why}", cap.id);
    }

    println!(
        "\nObligations active (hardware-independent): {}",
        resolution.obligations_active.len()
    );
    for ob in &resolution.obligations_active {
        println!("  - {}", ob.label.clone().unwrap_or_else(|| ob.id.clone()));
    }
    println!("\nPosture: {}", resolution.posture);

    // The sandbox profile, printed beside the capability tiering because they answer the two
    // halves of "what will this machine actually do": what it can RUN, and what CONFINES it.
    // Both are per-host resolutions, and both used to be invisible until something went wrong.
    println!("\n--- sandbox ---");
    print!("{}", app_lib::sandbox::profile::SandboxProfile::detect(None).report());

    runtime_surface();
}

/// Report the BACKEND SURFACE the app depends on — resolved against this machine's real filesystem.
///
/// WHY THIS EXISTS. Everything below is only true if a file is found where the code expects it, and
/// "where the code expects it" is platform-specific. Unit tests cannot answer it: they run in the
/// crate directory with whatever the dev box happens to have cached, which is exactly how the
/// embedder tests came to skip-and-report-`ok` on a clean Mac while the model sat correctly installed
/// two directories away.
///
/// So this is the honest substitute for "launch the app and click around": it exercises the same
/// resolution the commands use, on the real host, and prints what it found. It is also what a dev
/// should run first on any new machine — one command, no window, no GUI session.
fn runtime_surface() {
    println!("\n--- runtime surface ---");

    // ---------------------------------------------------------------- the flow kernel
    // No filesystem involved (the fixture is compiled in), so a failure here is a code problem,
    // not an environment one — which is worth distinguishing at a glance.
    #[cfg(feature = "prismpath")]
    {
        let graph = app_lib::flows::flow_graph(None);
        let problems = app_lib::flows::flow_check(None);
        println!(
            "  flow kernel      {} — kernel fixture {:?}: {} steps, start {:?}",
            if problems.is_empty() { "OK " } else { "BAD" },
            graph.name,
            graph.nodes.len(),
            graph.start
        );
        for p in &problems {
            println!("                       ! {p}");
        }
    }
    #[cfg(not(feature = "prismpath"))]
    {
        println!("  flow kernel      OFF — built without the default kernel (curriculum without choreography)");
    }

    // ---------------------------------------------------------------- the embedder
    let dirs = app_lib::mentor::embed::model_dir(None);
    let found = dirs.iter().find(|d| d.join("model.safetensors").exists());
    match found {
        None => {
            println!("  embedder         OFF — no model.safetensors in any candidate location:");
            for d in &dirs {
                println!("                       tried {}", d.display());
            }
            println!("                       fix: python3 scripts/fetch-embedder.py");
            println!("  P1 semantic      OFF — no embedder, so the layer fails to the floor (expected on the 8 GB tier)");
            println!("  retrieval        lexical only — the semantic tier needs the embedder");
            return;
        }
        Some(dir) => {
            println!("  embedder         ON  — {}", dir.display());
        }
    }

    // ------------------------------------------------------ P1: would it actually activate?
    // The same three-step gate `guard/p1.ts` applies, run here against the real files: identity
    // match (runtime and precision included), then fingerprint reproduction within tolerance.
    match app_lib::mentor::embed::embed_texts(None, &[app_lib::mentor::embed::FINGERPRINT_PROBE.to_string()]) {
        Ok(Some(vecs)) if !vecs.is_empty() => {
            let lock: serde_json::Value =
                serde_json::from_str(app_lib::mentor::embed::P1_LOCKFILE).expect("lockfile parses");
            let id_ok = lock["embedder_id"].as_str() == Some(app_lib::mentor::embed::EMBEDDER_ID);
            let pinned: Vec<f32> = lock["fingerprint"]
                .as_array()
                .map(|a| a.iter().filter_map(|v| v.as_f64()).map(|f| f as f32).collect())
                .unwrap_or_default();
            let cos: f32 = vecs[0].iter().zip(&pinned).map(|(a, b)| a * b).sum();

            // The tolerance is deliberate, and the Mac pass proved it necessary: candle on an M4 and
            // on a GB10 agree to ~7 significant digits, not bit-for-bit, so the same weights at the
            // same precision produce vectors that differ by ~1 ULP. A byte-equality check here would
            // fail on a machine where P1 is perfectly usable.
            println!(
                "  P1 semantic      {} — identity {} · fingerprint cos {:.6} (needs >= 0.9999)",
                if id_ok && cos >= 0.9999 { "ON " } else { "OFF" },
                if id_ok { "matches" } else { "MISMATCH" },
                cos
            );
            if !id_ok {
                println!("                       lockfile targets {}", lock["embedder_id"]);
                println!("                       this build ships {}", app_lib::mentor::embed::EMBEDDER_ID);
            }
        }
        // `Ok(Some(vecs))` with vecs empty: the guard above did not match it, and a match arm with a
        // guard does not count toward exhaustivity, so this arm is required as well as honest.
        Ok(Some(_)) => println!("  P1 semantic      OFF — embedder returned no vectors"),
        Ok(None) => println!("  P1 semantic      OFF — embedder present but reported absent"),
        Err(e) => println!("  P1 semantic      OFF — embedder failed to load: {e}"),
    }

    // ---------------------------------------------------------------- retrieval index
    // A build-time artifact of the content pack. Absent is a supported configuration (the app falls
    // back to the lexical signal), so this reports rather than complains.
    let index = std::path::Path::new("../public/packs/rust-book/index.json");
    if !index.exists() {
        println!("  retrieval        lexical only — no index shipped (npm run index:content)");
        return;
    }
    match std::fs::read_to_string(index).ok().and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok()) {
        Some(idx) => {
            let corpus = std::fs::read("../public/packs/rust-book/corpus.json").ok();
            let corpus_ok = corpus.map(|c| {
                use sha2::{Digest, Sha256};
                format!("{:x}", Sha256::digest(&c)) == idx["corpus_sha256"].as_str().unwrap_or("")
            });
            println!(
                "  retrieval        {} — {} chunks, embedder {}, corpus {}",
                if corpus_ok == Some(true) { "ON " } else { "OFF" },
                idx["chunks"].as_array().map(|a| a.len()).unwrap_or(0),
                if idx["embedder_id"].as_str() == Some(app_lib::mentor::embed::EMBEDDER_ID) { "matches" } else { "MISMATCH" },
                match corpus_ok {
                    Some(true) => "matches",
                    Some(false) => "STALE — reindex needed",
                    None => "not found",
                }
            );
        }
        None => println!("  retrieval        OFF — index present but unreadable"),
    }
}
