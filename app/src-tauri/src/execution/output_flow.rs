//! How an interactive run's output reaches the terminal: coalesced and budgeted.
//!
//! A program's pipe can deliver output far faster than a webview can draw it (`while True: print(...)` produces
//! hundreds of megabytes a second). Sending one Tauri event per 4 KB read made the webview do one state update, and
//! one copy of the terminal's lines, per event, and an unbounded stream of them. Two limits stand between the pipe and
//! the webview now. The first is a time and size window: output that arrives together leaves together, at most one
//! event every `WINDOW` unless a batch reaches `BATCH_MAX`; the first output after a quiet spell leaves at once, so a
//! prompt written before the program waits for input is never delayed. The second is a byte budget per run
//! (`RUN_BUDGET`, both streams together): output past it is read and thrown away, so the program still never blocks on
//! a full pipe and the CPU limit still ends a runaway loop, and the run reports once how much was not shown.

use super::interactive::InteractiveEvent;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// The shortest gap between two output events of one stream.
pub const WINDOW: Duration = Duration::from_millis(50);
/// The most text one output event carries; a batch this large leaves without waiting for the window.
pub const BATCH_MAX: usize = 64 * 1024;
/// The most output a run sends to the terminal, both streams together. The terminal keeps far less than this.
pub const RUN_BUDGET: usize = 4 * 1024 * 1024;

pub type Emit = Arc<dyn Fn(InteractiveEvent) + Send + Sync>;

/// What a run may still send, shared by its two streams.
pub struct RunBudget {
  state: Mutex<(usize, u64)>,
}

impl RunBudget {
  pub fn new(limit: usize) -> Self {
    RunBudget { state: Mutex::new((limit, 0)) }
  }

  /// Reserve up to `wanted` bytes; the rest is counted as not shown. Returns how many may be sent.
  fn take(&self, wanted: usize) -> usize {
    let mut s = self.state.lock().unwrap_or_else(|e| e.into_inner());
    let allowed = wanted.min(s.0);
    s.0 -= allowed;
    s.1 += (wanted - allowed) as u64;
    allowed
  }

  /// How many bytes were read and not sent.
  pub fn dropped(&self) -> u64 {
    self.state.lock().unwrap_or_else(|e| e.into_inner()).1
  }

  /// Whether the budget is spent — any output has been read and dropped. A run past this point has produced more than
  /// the terminal can show, so the waiter ends it promptly and uniformly on every OS, rather than leaving it to each
  /// platform's CPU or wall-clock limit (which ended the same flood anywhere from 16 to 59 seconds later).
  pub fn exhausted(&self) -> bool {
    self.state.lock().unwrap_or_else(|e| e.into_inner()).1 > 0
  }
}

/// The line a run ends with when part of its output was not shown.
pub fn truncation_notice(dropped: u64) -> String {
  format!("\n[output truncated, {dropped} bytes not shown]\n")
}

struct State {
  pending: Vec<u8>,
  closed: bool,
  last_flush: Instant,
}

/// One stream's batching: the reader pushes what it read, `run_flusher` (on its own thread) sends it on.
pub struct Coalescer {
  name: &'static str,
  run_id: Option<String>,
  emit: Emit,
  budget: Arc<RunBudget>,
  /// What was sent, up to the cap, for the Exit event.
  sink: Arc<Mutex<String>>,
  sink_cap: usize,
  state: Mutex<State>,
  wake: Condvar,
}

impl Coalescer {
  pub fn new(
    name: &'static str,
    run_id: Option<String>,
    emit: Emit,
    budget: Arc<RunBudget>,
    sink: Arc<Mutex<String>>,
    sink_cap: usize,
  ) -> Arc<Self> {
    Arc::new(Coalescer {
      name,
      run_id,
      emit,
      budget,
      sink,
      sink_cap,
      // The first output has waited "a window" already, so it leaves at once.
      state: Mutex::new(State { pending: Vec::new(), closed: false, last_flush: Instant::now() - WINDOW }),
      wake: Condvar::new(),
    })
  }

  /// Hand over what the reader read. Costs one lock and a copy; never waits for the terminal.
  pub fn push(&self, bytes: &[u8]) {
    let allowed = self.budget.take(bytes.len());
    if allowed == 0 {
      return;
    }
    let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
    st.pending.extend_from_slice(&bytes[..allowed]);
    self.wake.notify_one();
  }

  /// The stream ended: send what is left, then let the flusher return.
  pub fn close(&self) {
    let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
    st.closed = true;
    self.wake.notify_one();
  }

  /// Send batches until the stream is closed and empty. Runs on its own thread.
  pub fn run_flusher(&self) {
    let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
    loop {
      // Wait for something that can be sent: whole characters, or the end of the stream.
      loop {
        if st.closed {
          if st.pending.is_empty() {
            return;
          }
          break;
        }
        if sendable(&st.pending) > 0 {
          break;
        }
        st = self.wake.wait(st).unwrap_or_else(|e| e.into_inner());
      }
      // Then the rest of the window, unless a full batch is ready or the stream has ended.
      while !st.closed && st.pending.len() < BATCH_MAX {
        let due = st.last_flush + WINDOW;
        let now = Instant::now();
        if now >= due {
          break;
        }
        st = self.wake.wait_timeout(st, due - now).unwrap_or_else(|e| e.into_inner()).0;
      }
      let closed = st.closed;
      let text = take_batch(&mut st.pending, closed);
      st.last_flush = Instant::now();
      drop(st);
      if !text.is_empty() {
        self.send(text);
      }
      st = self.state.lock().unwrap_or_else(|e| e.into_inner());
    }
  }

  fn send(&self, text: String) {
    {
      let mut s = self.sink.lock().unwrap_or_else(|e| e.into_inner());
      if s.len() < self.sink_cap {
        let room = self.sink_cap - s.len();
        s.push_str(prefix_on_char_boundary(&text, room));
      }
    }
    (self.emit)(InteractiveEvent::Output { stream: self.name.to_string(), text, run_id: self.run_id.clone() });
  }
}

fn prefix_on_char_boundary(text: &str, max: usize) -> &str {
  if text.len() <= max {
    return text;
  }
  let mut end = max;
  while !text.is_char_boundary(end) {
    end -= 1;
  }
  &text[..end]
}

/// How many bytes at the end of `bytes` begin a UTF-8 character that is not complete yet.
fn incomplete_tail(bytes: &[u8]) -> usize {
  for back in 1..=3.min(bytes.len()) {
    let byte = bytes[bytes.len() - back];
    if byte & 0xC0 == 0x80 {
      continue; // a continuation byte: look further back for its start
    }
    let need = if byte >= 0xF0 {
      4
    } else if byte >= 0xE0 {
      3
    } else if byte >= 0xC0 {
      2
    } else {
      1
    };
    return if need > back { back } else { 0 };
  }
  0
}

/// How many of the leading bytes (at most one batch) are whole characters.
fn sendable(pending: &[u8]) -> usize {
  let cut = pending.len().min(BATCH_MAX);
  cut - incomplete_tail(&pending[..cut])
}

/// Take up to `BATCH_MAX` bytes off the front as text, keeping an unfinished character for the next batch unless the
/// stream is over.
fn take_batch(pending: &mut Vec<u8>, closed: bool) -> String {
  let cut = if closed && pending.len() <= BATCH_MAX { pending.len() } else { sendable(pending) };
  let text = String::from_utf8_lossy(&pending[..cut]).into_owned();
  pending.drain(..cut);
  text
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::sync::atomic::{AtomicUsize, Ordering};

  #[allow(clippy::type_complexity)] // test harness tuple return kept inline
  fn harness(limit: usize) -> (Arc<Coalescer>, Arc<RunBudget>, Arc<Mutex<Vec<String>>>, Arc<Mutex<String>>) {
    let events: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let sink_events = events.clone();
    let emit: Emit = Arc::new(move |e| {
      if let InteractiveEvent::Output { text, .. } = e {
        sink_events.lock().unwrap().push(text);
      }
    });
    let budget = Arc::new(RunBudget::new(limit));
    let sink = Arc::new(Mutex::new(String::new()));
    (Coalescer::new("stdout", Some("t".into()), emit, budget.clone(), sink.clone(), 256 * 1024), budget, events, sink)
  }

  fn run(c: &Arc<Coalescer>) -> std::thread::JoinHandle<()> {
    let c = c.clone();
    std::thread::spawn(move || c.run_flusher())
  }

  #[test]
  fn a_flood_is_cut_at_the_budget_and_the_rest_is_counted() {
    let (c, budget, events, sink) = harness(RUN_BUDGET);
    let flusher = run(&c);
    let chunk = [b'a'; 4096];
    let reads = 100 * 1024 * 1024 / chunk.len(); // 100 MB, as 4 KB reads, as fast as the thread can go
    let started = Instant::now();
    for _ in 0..reads {
      c.push(&chunk);
    }
    c.close();
    flusher.join().unwrap();
    let events = events.lock().unwrap();
    let sent: usize = events.iter().map(|t| t.len()).sum();
    assert_eq!(sent, RUN_BUDGET, "exactly the budget is sent");
    assert_eq!(budget.dropped() as usize, reads * chunk.len() - RUN_BUDGET, "everything else is counted");
    assert!(events.iter().all(|t| t.len() <= BATCH_MAX), "no event is larger than a batch");
    assert!(events.len() <= RUN_BUDGET / (BATCH_MAX / 2) + 4, "{} events for {} bytes", events.len(), sent);
    assert!(started.elapsed() < Duration::from_secs(10), "the flood is absorbed quickly: {:?}", started.elapsed());
    assert!(sink.lock().unwrap().len() <= 256 * 1024, "what the Exit event carries stays capped");
  }

  #[test]
  fn many_small_writes_leave_as_a_few_events() {
    let (c, _budget, events, _sink) = harness(RUN_BUDGET);
    let flusher = run(&c);
    for i in 0..5000 {
      c.push(format!("line {i}\n").as_bytes());
    }
    c.close();
    flusher.join().unwrap();
    let events = events.lock().unwrap();
    let all: String = events.iter().cloned().collect();
    assert!(all.starts_with("line 0\n") && all.ends_with("line 4999\n"), "in order, nothing lost");
    assert_eq!(all.lines().count(), 5000);
    assert!(events.len() < 50, "{} events for 5000 writes", events.len());
  }

  #[test]
  fn the_first_output_after_a_quiet_spell_leaves_without_waiting() {
    let (c, _budget, events, _sink) = harness(RUN_BUDGET);
    let flusher = run(&c);
    std::thread::sleep(WINDOW * 2);
    let at = Instant::now();
    c.push(b"Guess the number: ");
    while events.lock().unwrap().is_empty() && at.elapsed() < Duration::from_secs(2) {
      std::thread::sleep(Duration::from_millis(1));
    }
    assert!(at.elapsed() < WINDOW, "a prompt must not wait for the window: {:?}", at.elapsed());
    c.close();
    flusher.join().unwrap();
  }

  #[test]
  fn a_character_split_across_reads_is_not_broken() {
    let (c, _budget, events, _sink) = harness(RUN_BUDGET);
    let flusher = run(&c);
    let bytes = "héllo ✓ done".as_bytes();
    for b in bytes {
      c.push(std::slice::from_ref(b)); // one byte at a time splits every multi-byte character
      std::thread::sleep(Duration::from_millis(2));
    }
    c.close();
    flusher.join().unwrap();
    let all: String = events.lock().unwrap().iter().cloned().collect();
    assert_eq!(all, "héllo ✓ done");
  }

  #[test]
  fn the_notice_names_the_bytes_left_out() {
    assert_eq!(truncation_notice(1234), "\n[output truncated, 1234 bytes not shown]\n");
    let budget = RunBudget::new(10);
    assert_eq!(budget.take(6), 6);
    assert_eq!(budget.take(6), 4);
    assert_eq!(budget.take(6), 0);
    assert_eq!(budget.dropped(), 8);
  }

  #[test]
  fn an_unfinished_character_at_the_end_of_the_stream_is_still_sent() {
    let (c, _budget, events, _sink) = harness(RUN_BUDGET);
    let flusher = run(&c);
    c.push(&[b'o', b'k', 0xE2, 0x9C]); // the start of a three-byte character, never finished
    c.close();
    flusher.join().unwrap();
    let all: String = events.lock().unwrap().iter().cloned().collect();
    assert!(all.starts_with("ok"), "{all:?}");
  }

  #[test]
  fn emitting_never_blocks_the_reader() {
    // A terminal that is slow to take events must not slow the reader: pushes return while a send is in progress.
    let count = Arc::new(AtomicUsize::new(0));
    let c2 = count.clone();
    let emit: Emit = Arc::new(move |_| {
      c2.fetch_add(1, Ordering::SeqCst);
      std::thread::sleep(Duration::from_millis(200));
    });
    let budget = Arc::new(RunBudget::new(RUN_BUDGET));
    let c = Coalescer::new("stdout", None, emit, budget, Arc::new(Mutex::new(String::new())), 1024);
    let flusher = run(&c);
    let started = Instant::now();
    for _ in 0..1000 {
      c.push(b"x\n");
    }
    assert!(started.elapsed() < Duration::from_millis(100), "{:?}", started.elapsed());
    c.close();
    flusher.join().unwrap();
  }
}
