const AGENT_STATUSES = {
  IDLE: 'Idle',
  PLANNING: 'Planning',
  RUNNING: 'Running',
  WAITING_FOR_APPROVAL: 'Waiting for approval',
  VERIFYING: 'Verifying',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
  STOPPED: 'Stopped',
};

const VALID_TRANSITIONS = {
  [AGENT_STATUSES.IDLE]: [AGENT_STATUSES.PLANNING, AGENT_STATUSES.STOPPED, AGENT_STATUSES.FAILED],
  [AGENT_STATUSES.PLANNING]: [AGENT_STATUSES.RUNNING, AGENT_STATUSES.STOPPED, AGENT_STATUSES.FAILED],
  [AGENT_STATUSES.RUNNING]: [
    AGENT_STATUSES.RUNNING,
    AGENT_STATUSES.WAITING_FOR_APPROVAL,
    AGENT_STATUSES.VERIFYING,
    AGENT_STATUSES.STOPPED,
    AGENT_STATUSES.FAILED,
  ],
  [AGENT_STATUSES.WAITING_FOR_APPROVAL]: [
    AGENT_STATUSES.RUNNING,
    AGENT_STATUSES.STOPPED,
    AGENT_STATUSES.FAILED,
  ],
  [AGENT_STATUSES.VERIFYING]: [
    AGENT_STATUSES.COMPLETED,
    AGENT_STATUSES.RUNNING,
    AGENT_STATUSES.STOPPED,
    AGENT_STATUSES.FAILED,
  ],
  [AGENT_STATUSES.COMPLETED]: [],
  [AGENT_STATUSES.FAILED]: [],
  [AGENT_STATUSES.STOPPED]: [],
};

function canTransition(fromStatus, toStatus) {
  const allowed = VALID_TRANSITIONS[fromStatus];
  if (!allowed) return false;
  return allowed.includes(toStatus);
}

function transitionState(fromStatus, toStatus) {
  if (!canTransition(fromStatus, toStatus)) {
    throw new Error(`Invalid agent state transition: "${fromStatus}" -> "${toStatus}"`);
  }
  return toStatus;
}

function isTerminalStatus(status) {
  return (
    status === AGENT_STATUSES.COMPLETED ||
    status === AGENT_STATUSES.FAILED ||
    status === AGENT_STATUSES.STOPPED
  );
}

module.exports = {
  AGENT_STATUSES,
  VALID_TRANSITIONS,
  canTransition,
  transitionState,
  isTerminalStatus,
};
