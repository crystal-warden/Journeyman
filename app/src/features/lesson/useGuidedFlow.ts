import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getFlowKernel, type KernelGraph } from "../../flows/kernelClient";
import { stepsFor, awaitingEvents, isTerminal, type FlowStep } from "../../flows/guidedFlow";
import type { LessonFlow } from "../../flows/registry";
import { ALL_OF, resolveAllOf } from "../../flows/observedEvents";
import { loadFlowPosition, saveFlowPosition, clearFlowPosition, progressIdentity } from "../../flows/flowProgress";
import { lessonFlowHash } from "../../flows/lock";

function resolveSavedPosition(storeAt: string, flowId: string, hash: string, g: KernelGraph, textHash: string = hash) {
  let saved = loadFlowPosition(storeAt, hash);
  // A lesson that now declares its activity was saved against its text until then: adopt that save once, under the
  // new identity, so adding the field to a pack does not send every learner back to step one.
  if (saved === null && textHash !== hash) {
    const byText = loadFlowPosition(storeAt, textHash);
    if (byText !== null) {
      saved = { ...byText, docHash: hash };
      saveFlowPosition(storeAt, saved);
    }
  }
  // One-time migration: a position saved before progress was pack-scoped lives under the bare
  // flow id. Adopt it only when its docHash matches THIS lesson's text, then move it to the
  // pack-scoped key. The hash is what makes this safe: another pack's lesson never matches.
  if (saved === null && storeAt !== flowId) {
    const legacy = loadFlowPosition(flowId, hash);
    if (legacy !== null) {
      saved = legacy;
      saveFlowPosition(storeAt, legacy);
      clearFlowPosition(flowId);
    }
  }
  // Same-hash text implies the same graph, but the kernel is the authority on what parsed —
  // a saved node the graph does not contain resets the flow rather than crashing it.
  const savedValid = saved !== null && saved.current in g.nodes && saved.visited.every((v) => v in g.nodes);

  const cur = savedValid && saved ? saved.current : g.start;
  const vis = savedValid && saved ? saved.visited : [g.start];
  return { cur, vis, savedValid };
}

async function handleInitFlow(
  flowId: string | null,
  flowText: string | null,
  lockBytes: string | null,
  storeKey: string | null,
  cancelled: () => boolean,
  positionRef: React.MutableRefObject<string>,
  visitedRef: React.MutableRefObject<string[]>,
  docHashRef: React.MutableRefObject<string>,
  setters: {
    /** Marks the state as the one this lesson's text produced; a render before this sees no lesson state yet. */
    setLoadedFor: () => void;
    setKernelAvailable: (a: boolean) => void;
    setGraph: (g: KernelGraph | null) => void;
    setCurrent: (c: string) => void;
    setVisited: (v: string[]) => void;
    setDocHash: (h: string) => void;
  },
) {
  const kernel = await getFlowKernel();
  if (cancelled()) return;
  // Whether a kernel exists, not whether this chapter has a flow: a reading chapter must not leave every later
  // guided lesson saying "no routing kernel" (it did, until 2026-10-09).
  setters.setKernelAvailable(kernel !== null);
  if (!kernel || flowId === null || flowText === null) {
    setters.setGraph(null);
    setters.setCurrent("");
    setters.setVisited([]);
    setters.setDocHash("");
    positionRef.current = "";
    visitedRef.current = [];
    docHashRef.current = "";
    setters.setLoadedFor();
    return;
  }
  const g = await kernel.loadGraph(flowText);
  // The ledger's flow identity binds the LOCK too, when the lesson has one — so a locked
  // advance is only verifiable against the exact vectors it ran under.
  const hash = await lessonFlowHash(flowText, lockBytes!);
  if (cancelled()) return;
  const storeAt = storeKey ?? flowId;
  // The ledger keeps the exact text's hash as the flow's identity; the learner's place is keyed to the lesson's
  // declared activity when it has one (flowProgress.ts, progressIdentity).
  const progressId = progressIdentity(flowText, hash);
  const { cur, vis, savedValid } = resolveSavedPosition(storeAt, flowId, progressId, g, hash);
  setters.setGraph(g);
  setters.setCurrent(cur);
  setters.setVisited(vis);
  setters.setDocHash(hash);
  setters.setLoadedFor();
  positionRef.current = cur;
  visitedRef.current = vis;
  docHashRef.current = progressId;
  if (!savedValid) {
    saveFlowPosition(storeAt, { current: cur, visited: vis, docHash: progressId });
  }
}

async function handleEmitFlow(
  event: string,
  graph: KernelGraph | null,
  flowId: string | null,
  flowText: string | null,
  storeKey: string | null,
  positionRef: React.MutableRefObject<string>,
  visitedRef: React.MutableRefObject<string[]>,
  docHashRef: React.MutableRefObject<string>,
  activeFlowIdRef: React.MutableRefObject<string | null>,
  setCurrent: (c: string) => void,
  setVisited: (v: string[]) => void,
): Promise<string | null> {
  if (!graph || flowId === null || flowText === null) return null;
  const from = positionRef.current;
  // A run's all-of event stands for the conjunction the step awaits, when the run passed every test it names.
  if (event.includes(`@${ALL_OF}`)) {
    const awaited = resolveAllOf(event, awaitingEvents(graph, from));
    if (awaited === null) return null;
    event = awaited;
  }
  const kernel = await getFlowKernel();
  if (!kernel) return null;
  const next = await kernel.advance(from, event, flowText);
  // The guards: only apply a transition that starts where the learner still is, in the flow
  // that is still active. A stale resolution — the learner moved, or switched chapters, while
  // this event was in flight — is discarded.
  if (!next || positionRef.current !== from || activeFlowIdRef.current !== flowId) {
    return null;
  }
  positionRef.current = next;
  const vis = visitedRef.current.includes(next) ? visitedRef.current : [...visitedRef.current, next];
  visitedRef.current = vis;
  setCurrent(next);
  setVisited(vis);
  saveFlowPosition(storeKey ?? flowId, {
    current: next,
    visited: vis,
    docHash: docHashRef.current,
  });
  return next;
}

/**
 * React binding for the Guided Path flow. Deliberately thin — display behaviour lives in
 * `guidedFlow.ts`, routing lives in the kernel; this only holds the learner's position.
 *
 * THE FLOW IS PACK DATA AND THE KERNEL IS A PLUG. The lesson text arrives from the content-pack
 * loader (never compiled in), and `getFlowKernel()` may resolve to NULL in a kernel-less shell —
 * `kernelAvailable` goes false and the panel says "no routing engine" instead of pretending to
 * load forever. A `null` flow (reading-only chapter, no pack) is a lesson-less state: no graph,
 * no steps, emits ignored.
 *
 * THE ASYNC SHAPE IS THE CONTRACT. Loading the graph and delivering an event are awaits; a
 * monotone guard drops a resolution for a position the learner has already left, and a flow
 * guard drops one that resolves after the active flow changed. Position persists per flow
 * (`flowProgress.ts`), keyed to the document's hash: a relaunch resumes, a re-authored lesson
 * restarts, corrupt state resets to floor.
 */
function buildGuidedFlowResult(
  graph: KernelGraph | null,
  current: string,
  visited: string[],
  docHash: string,
  kernelAvailable: boolean,
) {
  /** Every step the lesson declares, in lesson order. Empty until the kernel has answered. */
  const steps: FlowStep[] = graph ? stepsFor(graph, current, visited) : [];

  return {
    /** Every step the lesson declares, in lesson order. Empty until the kernel has answered. */
    steps,
    /** The step the learner is on. */
    current,
    /** True once the flow reaches a step with no outgoing transitions. */
    isComplete: graph ? isTerminal(graph, current) : false,
    /** Events that would advance the current step. */
    awaiting: graph ? awaitingEvents(graph, current) : [],
    /** The parsed flow graph — the authority on nodes, incl. detour-node instructions (content). */
    graph,
    /** sha256 of the active flow document; "" while unresolved or when no flow is active. */
    docHash,
    /** False in a kernel-less shell — curriculum without choreography. */
    kernelAvailable,
  };
}

/**
 * React binding for the Guided Path flow. Deliberately thin — display behaviour lives in
 * `guidedFlow.ts`, routing lives in the kernel; this only holds the learner's position.
 *
 * THE FLOW IS PACK DATA AND THE KERNEL IS A PLUG. The lesson text arrives from the content-pack
 * loader (never compiled in), and `getFlowKernel()` may resolve to NULL in a kernel-less shell —
 * `kernelAvailable` goes false and the panel says "no routing engine" instead of pretending to
 * load forever. A `null` flow (reading-only chapter, no pack) is a lesson-less state: no graph,
 * no steps, emits ignored.
 *
 * THE ASYNC SHAPE IS THE CONTRACT. Loading the graph and delivering an event are awaits; a
 * monotone guard drops a resolution for a position the learner has already left, and a flow
 * guard drops one that resolves after the active flow changed. Position persists per flow
 * (`flowProgress.ts`), keyed to the document's hash: a relaunch resumes, a re-authored lesson
 * restarts, corrupt state resets to floor.
 */
export function useGuidedFlow(flow: LessonFlow | null, lockBytes: string | null = null) {
  const [graph, setGraph] = useState<KernelGraph | null>(null);
  /** The step the learner is on. */
  const [current, setCurrent] = useState<string>("");
  const [visited, setVisited] = useState<string[]>([]);
  /** sha256 of the active flow document — the ledger's flow identity. Empty until resolved. */
  const [docHash, setDocHash] = useState<string>("");
  /** False once the kernel probe resolves to "no kernel installed". */
  const [kernelAvailable, setKernelAvailable] = useState<boolean>(true);

  /**
   * The lesson the state above was built for. A new lesson's graph arrives after awaits (the kernel, the hash), and until
   * it does the state is the previous lesson's: drawn for the new one it read "complete" (the old lesson's last step)
   * for about a second after Next. State built for another lesson is not shown.
   */
  const [loadedFor, setLoadedFor] = useState<{ id: string | null; text: string | null } | null>(null);

  const positionRef = useRef<string>("");
  const visitedRef = useRef<string[]>([]);
  const docHashRef = useRef<string>("");
  const activeFlowIdRef = useRef<string | null>(null);

  const flowId = flow?.id ?? null;
  const flowText = flow?.text ?? null;
  // Where position is persisted: the pack-scoped progress key when the pack provides one, so two packs
  // sharing a chapter id never overwrite each other's position; otherwise the bare flow id.
  const storeKey = flow?.progressKey ?? flowId;

  useEffect(() => {
    activeFlowIdRef.current = flowId;
    let cancelled = false;
    void handleInitFlow(flowId, flowText, lockBytes, storeKey, () => cancelled, positionRef, visitedRef, docHashRef, {
      setLoadedFor: () => setLoadedFor({ id: flowId, text: flowText }),
      setKernelAvailable,
      setGraph,
      setCurrent,
      setVisited,
      setDocHash,
    });
    return () => {
      cancelled = true;
    };
  }, [flowId, flowText, lockBytes, storeKey]);

  /** Feed an event to the flow. Resolves to the new step id, or null when it did not apply. */
  const loaded = loadedFor !== null && loadedFor.id === flowId && loadedFor.text === flowText;

  const emit = useCallback(
    (event: string) =>
      handleEmitFlow(
        event,
        loaded ? graph : null,
        flowId,
        flowText,
        storeKey,
        positionRef,
        visitedRef,
        docHashRef,
        activeFlowIdRef,
        setCurrent,
        setVisited,
      ),
    [graph, loaded, flowId, flowText, storeKey],
  );

  const reset = useCallback(() => {
    if (!graph || !loaded || flowId === null) return;
    positionRef.current = graph.start;
    visitedRef.current = [graph.start];
    setCurrent(graph.start);
    setVisited([graph.start]);
    clearFlowPosition(storeKey ?? flowId);
  }, [graph, loaded, flowId, storeKey]);

  return useMemo(
    // emit and reset sit beside the built state, not inside the builder: it runs during render and
    // must not be handed functions that touch refs (they are called later, from events).
    () => ({
      ...(loaded
        ? buildGuidedFlowResult(graph, current, visited, docHash, kernelAvailable)
        : buildGuidedFlowResult(null, "", [], "", kernelAvailable)),
      emit,
      reset,
    }),
    [graph, loaded, current, visited, docHash, kernelAvailable, emit, reset],
  );
}
