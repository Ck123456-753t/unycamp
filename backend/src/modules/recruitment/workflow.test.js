import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { APPLICATION_STAGES, canTransitionApplication, DEFAULT_ONBOARDING_TASKS } from './workflow.js';

describe('recruitment application workflow', () => {
  it('allows only expected forward stages and terminal outcomes', () => {
    assert.equal(canTransitionApplication('submitted', 'screening'), true);
    assert.equal(canTransitionApplication('screening', 'shortlisted'), true);
    assert.equal(canTransitionApplication('interview', 'offer'), true);
    assert.equal(canTransitionApplication('offer', 'offer_accepted'), true);
    assert.equal(canTransitionApplication('submitted', 'offer_accepted'), false);
    assert.equal(canTransitionApplication('rejected', 'screening'), false);
    assert.equal(canTransitionApplication('offer_accepted', 'rejected'), false);
    assert.equal(canTransitionApplication('unknown', 'screening'), false);
  });

  it('defines explicit stages and onboarding checklist defaults', () => {
    assert.deepEqual(APPLICATION_STAGES, ['submitted', 'screening', 'shortlisted', 'interview', 'offer', 'offer_accepted', 'rejected', 'withdrawn']);
    assert.ok(DEFAULT_ONBOARDING_TASKS.length >= 3);
    assert.equal(new Set(DEFAULT_ONBOARDING_TASKS.map((task) => task.key)).size, DEFAULT_ONBOARDING_TASKS.length);
  });
});