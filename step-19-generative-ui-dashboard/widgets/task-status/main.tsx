import { useEffect, useState } from "react";
import { periodName, reportViewSchema, type ReportView } from "../../src/widget-data";
import { Report } from "../library/report";
import { show, textOf, useToolResult, Waiting } from "../shared/host";
import "./status.css";

const LABELS: Record<ReportView["status"], string> = {
  running: "Being built",
  waiting_for_confirmation: "Waiting for your answer",
  waiting_for_approval: "Ready, waiting for an admin's approval",
  published: "Published",
  refused: "Refused",
  expired: "Expired",
  failed: "Failed",
  cancelled: "Cancelled",
};
const isMoving = ({ status }: ReportView) => status === "running" || status === "waiting_for_confirmation";

const CHECK_EVERY_MS = 3_000;
// About five minutes. After that a forgotten chat stops asking, and a button takes over.
const MAX_CHECKS = 100;

function TaskStatus() {
  const { app, incoming } = useToolResult("TaskStatus", reportViewSchema);
  const [latest, setLatest] = useState<ReportView | null>(null);
  const [checks, setChecks] = useState(0);
  const [problem, setProblem] = useState("");
  const view = latest ?? (incoming.state === "ready" ? incoming.data : null);
  const runId = view?.runId;
  const watching = view !== null && isMoving(view) && checks < MAX_CHECKS;

  // While the report is moving, ask again every few seconds. The app makes the call with the
  // person's own token, so the server checks who they are each time.
  useEffect(() => {
    if (!app || !watching || !runId) return;
    let gone = false;
    const timer = setTimeout(async () => {
      try {
        const answer = await app.callServerTool({ name: "get_report_status", arguments: { runId } });
        if (gone) return;
        const next = answer.isError ? null : reportViewSchema.safeParse(answer.structuredContent);
        if (next?.success) setLatest(next.data);
        setProblem(next?.success ? "" : textOf(answer) || "The status could not be read.");
      } catch {
        if (!gone) setProblem("The status could not be read just now.");
      }
      if (!gone) setChecks((n) => n + 1);
    }, CHECK_EVERY_MS);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [app, watching, runId, checks]);

  if (!view) return incoming.state === "ready" ? null : <Waiting incoming={incoming} />;
  const { status, step, progress, reason, report, currency } = view;

  return (
    <div className="stack">
      <div>
        <h1>Sales report, {periodName(view)}</h1>
        <p className="soft" role="status">{LABELS[status]}</p>
      </div>
      {isMoving(view) && (
        <div className="stack tight">
          {/* Real steps of the Workflow. Until the orders are counted nobody knows how many there are, so the bar has no value. */}
          <progress aria-label="Finished steps" max={progress.total ?? 1} value={progress.total ? progress.done : undefined} />
          <p className="soft">{step}{progress.total ? `. ${progress.done} of ${progress.total} steps done.` : ""}</p>
          {status === "waiting_for_confirmation" && <p>This report covers more than a year. Answer the question in the chat to go on.</p>}
        </div>
      )}
      {reason && <p className={status === "cancelled" ? undefined : "problem"}>{reason}</p>}
      {report && <Report report={report} currency={currency} />}
      {isMoving(view) && !watching && <div className="row"><button onClick={() => setChecks(0)}>Check again</button></div>}
      {problem && <p className="problem" role="alert">{problem}</p>}
    </div>
  );
}

show(<TaskStatus />);
