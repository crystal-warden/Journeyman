/** Where the learner was: the lesson, and the step when the lesson is the page on screen. */
export interface ResumePlace {
  lesson: string;
  step?: { n: number; of: number; title: string };
}

/**
 * "Pick up where you left off": on opening the app, the lesson and step the learner was on, with one button to go
 * there. Shown once per opening, never on a first run, and gone when dismissed or used.
 */
export function ResumeCard({
  place,
  onGo,
  onDismiss,
}: {
  place: ResumePlace;
  onGo: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="resume-card" role="note" aria-label="Pick up where you left off" data-qa="resume-card">
      <span className="resume-card-text">
        <strong>Pick up where you left off:</strong> {place.lesson}
        {place.step ? `, step ${place.step.n} of ${place.step.of}: ${place.step.title}` : ""}.
      </span>
      <button type="button" className="btn btn-primary" onClick={onGo} data-qa="resume-go">
        Go there
      </button>
      <button type="button" className="btn" onClick={onDismiss} aria-label="Dismiss the note about where you left off">
        Not now
      </button>
    </div>
  );
}
