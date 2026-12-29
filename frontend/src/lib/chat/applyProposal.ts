// What Confirm on a chat proposal card does to the tracker. The writes come in
// as functions (ChatView passes `ipc.tracker`), so the rules are tested
// without Electron: every write is a locked main-process call, notes are added
// to what is there, and "add to applications" never moves a status back.

import { applicationStatusOf, cellSafe, isForwardStatus } from '../applicationsDoc'
import type { ApplicationFieldsArgs, ApplicationUpsertArgs, ApplicationWriteResult } from '../trackerWrite'
import type { StatusChangeRequest, StatusChangeResult } from '../statusLog'
import { describeDecision, tierForProposal, type ChatProposal } from './proposals'

export interface ProposalTracker {
  upsertApplication: (args: ApplicationUpsertArgs) => Promise<ApplicationWriteResult | null>
  updateApplicationFields: (args: ApplicationFieldsArgs) => Promise<ApplicationWriteResult | null>
  setStatus: (req: StatusChangeRequest) => Promise<StatusChangeResult | null>
}

function written(result: ApplicationWriteResult | null): string {
  if (!result) throw new Error('Tracker changes are unavailable here.')
  if (!result.ok) throw new Error(result.error)
  return result.content
}

async function setStatus(tracker: ProposalTracker, req: Omit<StatusChangeRequest, 'source'> & { company: string; role: string }): Promise<void> {
  const result = await tracker.setStatus({ ...req, company: cellSafe(req.company), role: cellSafe(req.role), source: 'chat' })
  if (!result) throw new Error('Status changes are unavailable here.')
  if (!result.ok) {
    // A status move needs a row to move; say so rather than no-op'ing.
    throw new Error(result.code === 'ENOAPP' ? `${req.company} — ${req.role} isn't in your applications yet.` : result.error)
  }
}

/** Applies one confirmed proposal; returns the line the card shows once
 *  applied. Confirming twice changes nothing the second time. */
export async function applyProposal(proposal: ChatProposal, tracker: ProposalTracker): Promise<string> {
  const { company, role } = proposal
  if (proposal.kind === 'status') {
    await setStatus(tracker, { company, role, status: proposal.status, date: proposal.date, stage: proposal.stage })
    return describeDecision(proposal, 'applied')
  }

  // Create the row (or refresh its score), then the cells the upsert doesn't
  // own, then the status.
  let content = written(await tracker.upsertApplication({
    company, role,
    match: proposal.match ?? null,
    ease: proposal.ease ?? null,
    tier: tierForProposal(proposal),
    deadline: proposal.deadline,
  }))
  if (proposal.deadline !== undefined || proposal.notes !== undefined) {
    content = written(await tracker.updateApplicationFields({
      company, role, patch: { deadline: proposal.deadline, notes: proposal.notes },
    }))
  }
  const current = applicationStatusOf(content, company, role) ?? 'Evaluated'
  const wanted = proposal.status
  if (wanted && isForwardStatus(current, wanted)) {
    await setStatus(tracker, { company, role, status: wanted })
    return describeDecision(proposal, 'applied')
  }
  const done = describeDecision({ ...proposal, status: undefined }, 'applied')
  return wanted && wanted !== current ? `${done} (already tracked: status stays ${current})` : done
}
