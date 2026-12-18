import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../server/config.ts';

test('loadConfig defaults allowSignup to false when DEMETER_ALLOW_SIGNUP is unset', () => {
  const saved = process.env.DEMETER_ALLOW_SIGNUP;
  try {
    delete process.env.DEMETER_ALLOW_SIGNUP;
    assert.equal(loadConfig().allowSignup, false);
  } finally {
    if (saved === undefined) {
      delete process.env.DEMETER_ALLOW_SIGNUP;
    } else {
      process.env.DEMETER_ALLOW_SIGNUP = saved;
    }
  }
});

test('loadConfig returns allowSignup true when DEMETER_ALLOW_SIGNUP=true', () => {
  const saved = process.env.DEMETER_ALLOW_SIGNUP;
  try {
    process.env.DEMETER_ALLOW_SIGNUP = 'true';
    assert.equal(loadConfig().allowSignup, true);
  } finally {
    if (saved === undefined) {
      delete process.env.DEMETER_ALLOW_SIGNUP;
    } else {
      process.env.DEMETER_ALLOW_SIGNUP = saved;
    }
  }
});
