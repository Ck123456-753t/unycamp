export const APPLICATION_STAGES = Object.freeze([
  'submitted', 'screening', 'shortlisted', 'interview', 'offer', 'offer_accepted', 'rejected', 'withdrawn',
]);

const allowedTransitions = Object.freeze({
  submitted: ['screening', 'rejected', 'withdrawn'],
  screening: ['shortlisted', 'rejected', 'withdrawn'],
  shortlisted: ['interview', 'rejected', 'withdrawn'],
  interview: ['offer', 'rejected', 'withdrawn'],
  offer: ['offer_accepted', 'rejected', 'withdrawn'],
  offer_accepted: [],
  rejected: [],
  withdrawn: [],
});

export function canTransitionApplication(from, to) {
  return Boolean(allowedTransitions[from]?.includes(to));
}

export const DEFAULT_ONBOARDING_TASKS = Object.freeze([
  { key: 'identity_documents', label: 'Collect and verify identity documents' },
  { key: 'employment_documents', label: 'Prepare appointment and employment documents' },
  { key: 'department_assignment', label: 'Confirm department and reporting assignment' },
  { key: 'orientation', label: 'Schedule institutional orientation' },
]);