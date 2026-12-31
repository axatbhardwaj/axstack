// Model cards are optional local data. Only the dispatcher can supply a candidate.
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { decodeUtf8 } from './lib/strict-input.mjs';
import { measuredPool } from './quota-pick.mjs';

// The builder normalizes each strength to 0..100. Neither cutoff is measured.
// Keep a small score fluctuation from overriding the role, and retire old snapshots.
const margin = 10;
const maxDays = 30;
export const scorePolicy = `A lead of ${margin} points and a maximum age of ${maxDays} UTC days are judgments, not measured cutoffs.`;
export const strengths = ['coding_bugfix', 'agentic_terminal', 'frontend_ui_design', 'deep_reasoning_math',
  'long_context', 'research_factuality', 'writing_comms'];

function readFile(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || !(stat.mode & 0o444)) throw Error('expected a readable regular file');
    const text = decodeUtf8(readFileSync(fd));
    if (text === null) throw Error('invalid UTF-8');
    try { return JSON.parse(text); } catch { throw Error('invalid JSON'); }
  } finally { closeSync(fd); }
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function scoresOf(cards, task, now) {
  if (!object(cards) || !object(cards.models)) throw Error('missing models');
  const date = cards.snapshot_date;
  const stamp = Date.parse(date);
  if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(stamp)
      || new Date(stamp).toISOString().slice(0, 10) !== date) throw Error('invalid snapshot date');
  if (stamp > now) throw Error('future snapshot');
  if (Math.floor((now - stamp) / 86400000) > maxDays) throw Error('stale snapshot');
  const scores = new Map();
  for (const card of Object.values(cards.models)) {
    const id = card?.dispatch_model_id;
    const values = card?.domain_strengths_0_100;
    if (typeof id !== 'string' || !id.trim() || !object(values)) throw Error('invalid model entry');
    if (scores.has(id)) throw Error('duplicate dispatch model');
    const required = strengths.includes(task) ? [task] : strengths;
    if (required.some(key => !Number.isFinite(values[key]) || values[key] < 0 || values[key] > 100)) {
      throw Error('missing or invalid strength');
    }
    scores.set(id, values[task]);
  }
  if (!scores.size) throw Error('empty model list');
  return scores;
}

export function readScores(path, task, now) {
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  try {
    const cards = readFile(path ?? join(config, 'axstack', 'model_cards.json'));
    return { scores: scoresOf(cards, task, now) };
  } catch (error) {
    const why = error.code === 'ENOENT' ? 'missing' : error.code ? 'unreadable' : error.message;
    if (path) throw Error(`--cards: ${why}`);
    return { reason: `Scores unavailable (model_cards.json in the Axstack config directory, ${why}).` };
  }
}

function healthy(pool) {
  return measuredPool(pool) && pool.state === 'ok' && !pool.stale && !pool.degraded && !pool.partial
    && pool.pressureEstimated === false;
}

function poolCondition({ lab, pools }) {
  const pool = pools[lab];
  const condition = pool.stale ? 'stale' : pool.state !== 'ok' ? pool.state
    : pool.pressureEstimated ? 'based on estimated pressure' : 'missing a reliable measurement';
  return `The usual ${lab} pool is ${condition}.`;
}

// A fresh reading in a barred lab cannot establish that the role has a healthy choice.
async function hasHealthyPool({ pools, lab }, ask, pin) {
  if (healthy(pools[lab])) return true;
  if (pin) return false;
  for (const [other, pool] of Object.entries(pools)) {
    if (healthy(pool) && (await ask(other)).action === 'pick') return true;
  }
  return false;
}

export async function driverChoice(ordinary, { rule, task, ask, readCards }) {
  const keep = reason => ({ answer: ordinary, rule, reason });
  if (rule === 'fixed') return keep('The purpose fixes the model and leaves no choice for the task type.');
  const healthyChoice = await hasHealthyPool(ordinary, ask, rule === 'lab');
  const unscored = task === 'other' ? 'The task type other has no score.' : '';
  if (!healthyChoice) return keep(`No healthy eligible pool remained. ${unscored}`.trim());
  if (unscored) return keep(unscored);
  if (rule !== 'role') return keep(`${rule} requirement takes precedence over scores (${ordinary.reason}).`);
  const { answer, reason } = await compare(ordinary, readCards(), ask);
  return answer ? { answer, rule: 'strength', reason } : keep(reason);
}

export async function compare(ordinary, cards, ask) {
  const { lab, pools, target } = ordinary;
  if (!healthy(pools[lab])) return { reason: poolCondition(ordinary) };
  const alternatives = [];
  for (const [other, pool] of Object.entries(pools)) {
    if (lab === other || !healthy(pool)) continue;
    const answer = await ask(other);
    if (answer.action === 'pick') alternatives.push(answer);
  }
  if (!alternatives.length) return { reason: 'No other allowed pool is healthy.' };
  const { scores } = cards;
  if (!scores) return cards;
  // Zero can mean no benchmark data. It cannot establish a lead in either direction.
  const baseline = scores.get(target.model);
  if (!baseline) return { reason: 'No usable strength for the usual model.' };
  const [best, next] = alternatives.map(answer => ({ answer, score: scores.get(answer.target.model) }))
    .filter(entry => entry.score).sort((a, b) => b.score - a.score);
  if (!best) return { reason: 'No other eligible model has a usable strength.' };
  if (baseline > best.score) return { reason: 'The available scores agree with the ordinary pick.' };
  if (best.score < baseline + margin) return { reason: `No strength clears the required lead. ${scorePolicy}` };
  if (next?.score === best.score) return { reason: 'Equal leading strengths.' };
  return { answer: best.answer, reason: `Strength ${best.score} over ${baseline} for ${target.model}. ${scorePolicy}` };
}
